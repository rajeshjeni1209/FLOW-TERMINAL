import { z } from 'zod';
import { sqliteDb } from '../db/database.js';
import { CHARGE_PRESETS } from '../backtest/charges.js';
import type { RiskSettings } from './types.js';

// Own tables (created on import) so this module does not depend on edits to db/database.ts.
sqliteDb.exec(`
CREATE TABLE IF NOT EXISTS risk_settings (id INTEGER PRIMARY KEY CHECK(id=1), settings_json TEXT NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS risk_state (mode TEXT PRIMARY KEY, state_json TEXT NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS risk_audit (id INTEGER PRIMARY KEY AUTOINCREMENT, time INTEGER NOT NULL, mode TEXT, type TEXT NOT NULL, details_json TEXT NOT NULL);
`);

/** The user's defaults. Charges: equity-intraday preset ("₹20 or 0.03% per order, lower") — UNVERIFIED for Sahi. */
export const DEFAULT_RISK_SETTINGS: RiskSettings = {
  capital: 5000,
  riskPerTradePct: 2,
  minRewardRisk: 2,
  maxDailyLossPct: 4,
  maxTradesPerDay: 3,
  maxOpenPositions: 1,
  maxConsecutiveLosses: 2,
  maxDrawdownPct: 15,
  slippagePct: 0.05,
  leverage: 1,
  optionsEnabled: false,
  charges: CHARGE_PRESETS.EQUITY_INTRADAY
};

const chargesSchema = z.object({
  preset: z.enum(['FUTURES', 'OPTIONS', 'EQUITY_INTRADAY', 'CUSTOM', 'NONE']),
  brokeragePerOrder: z.number().min(0).max(1000), brokerageCapPct: z.number().min(0).max(5).optional(),
  sttSellPct: z.number().min(0).max(1), exchangeTxnPct: z.number().min(0).max(1), sebiPerCrore: z.number().min(0).max(1000),
  stampBuyPct: z.number().min(0).max(1), gstPct: z.number().min(0).max(50)
});

/** Bounds are deliberately tight: these settings exist to LIMIT risk. */
export const riskSettingsSchema = z.object({
  capital: z.number().positive().max(1e9),
  riskPerTradePct: z.number().positive().max(5),
  minRewardRisk: z.number().min(1).max(20),
  maxDailyLossPct: z.number().positive().max(20),
  maxTradesPerDay: z.number().int().min(1).max(50),
  maxOpenPositions: z.number().int().min(1).max(10),
  maxConsecutiveLosses: z.number().int().min(1).max(20),
  maxDrawdownPct: z.number().positive().max(50),
  slippagePct: z.number().min(0).max(2),
  leverage: z.number().min(1).max(5),
  optionsEnabled: z.boolean(),
  charges: chargesSchema
}).refine(s => s.maxDailyLossPct >= s.riskPerTradePct, { message: 'maxDailyLossPct must be at least riskPerTradePct', path: ['maxDailyLossPct'] });

export type SettingsResult = { ok: true; settings: RiskSettings } | { ok: false; errors: string[] };

export function validateRiskSettings(input: unknown): SettingsResult {
  const r = riskSettingsSchema.safeParse(input);
  return r.success ? { ok: true, settings: r.data as RiskSettings } : { ok: false, errors: r.error.issues.map(i => `${i.path.join('.') || '(root)'}: ${i.message}`) };
}

export function audit(type: string, details: Record<string, unknown>, mode: string | null = null): void {
  sqliteDb.prepare(`INSERT INTO risk_audit(time, mode, type, details_json) VALUES (?, ?, ?, ?)`).run(Date.now(), mode, type, JSON.stringify(details));
}

export function loadRiskSettings(): RiskSettings {
  const row = sqliteDb.prepare(`SELECT settings_json FROM risk_settings WHERE id=1`).get() as { settings_json: string } | undefined;
  if (!row) return DEFAULT_RISK_SETTINGS;
  const v = validateRiskSettings({ ...DEFAULT_RISK_SETTINGS, ...JSON.parse(row.settings_json) });
  return v.ok ? v.settings : DEFAULT_RISK_SETTINGS;
}

/** Validates and stores a (partial) update; every change is audited. */
export function saveRiskSettings(patch: Partial<RiskSettings>): SettingsResult {
  const current = loadRiskSettings();
  const v = validateRiskSettings({ ...current, ...patch, charges: { ...current.charges, ...(patch.charges ?? {}) } });
  if (!v.ok) return v;
  sqliteDb.prepare(`INSERT INTO risk_settings(id, settings_json, updated_at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET settings_json=excluded.settings_json, updated_at=excluded.updated_at`)
    .run(JSON.stringify(v.settings), Date.now());
  audit('SETTINGS_CHANGED', { before: current, after: v.settings });
  return v;
}
