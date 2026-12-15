import { z } from 'zod';
import { DEFAULT_SETTINGS, type AppSettings } from '@flow/shared';
import { sqliteDb } from '../db/database.js';

/** Every analysis threshold is a default the user can edit. Stored as one JSON document. */
const settingsSchema = z.object({
  marketFlow: z.object({
    topN: z.number().int().min(5).max(50),
    priceNeutralPct: z.number().min(0).max(5),
    oiNeutralPct: z.number().min(0).max(20),
    unchangedPct: z.number().min(0).max(1)
  }),
  heatmap: z.object({
    volumeAvgDays: z.number().int().min(5).max(60),
    pctScale: z.number().min(0.5).max(20),
    oiScale: z.number().min(1).max(100)
  }),
  orderBlocks: z.object({
    pivotLeft: z.number().int().min(1).max(10),
    pivotRight: z.number().int().min(1).max(10),
    atrPeriod: z.number().int().min(2).max(100),
    minMoveAtr: z.number().min(0).max(10),
    maxObLookback: z.number().int().min(1).max(100),
    lookbackDays5m: z.number().int().min(1).max(30),
    lookbackDays15m: z.number().int().min(1).max(90),
    lookbackDays1h: z.number().int().min(5).max(365)
  })
});

type Section = keyof AppSettings;
const SECTIONS = Object.keys(DEFAULT_SETTINGS) as Section[];

/** Section-by-section merge, so a settings key added later gets its default and a patch can change one value. */
function mergeSettings(base: AppSettings, patch: Partial<Record<Section, object>>): AppSettings {
  const out = { ...base } as Record<Section, object>;
  for (const s of SECTIONS) out[s] = { ...base[s], ...(patch[s] ?? {}) };
  return out as AppSettings;
}

const KEY = 'analysis';

export class SettingsError extends Error {
  constructor(public readonly details: string[]) { super('Invalid settings'); }
}

export class SettingsStore {
  private cache?: AppSettings;

  get(): AppSettings {
    if (this.cache) return this.cache;
    const row = sqliteDb.prepare(`SELECT value_json FROM app_settings WHERE key=?`).get(KEY) as { value_json: string } | undefined;
    // Stored values are merged over the defaults, so settings added later get their default automatically.
    const stored = row ? JSON.parse(row.value_json) as Partial<Record<Section, object>> : {};
    const merged = mergeSettings(DEFAULT_SETTINGS, stored);
    const parsed = settingsSchema.safeParse(merged);
    this.cache = parsed.success ? parsed.data : DEFAULT_SETTINGS;
    return this.cache;
  }

  /** Partial update; returns the full validated settings. */
  update(patch: unknown): AppSettings {
    const current = this.get();
    const next = mergeSettings(current, (patch ?? {}) as Partial<Record<Section, object>>);
    const parsed = settingsSchema.safeParse(next);
    if (!parsed.success) throw new SettingsError(parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`));
    sqliteDb.prepare(`INSERT INTO app_settings(key,value_json,updated_at) VALUES(?,?,?)
      ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at`).run(KEY, JSON.stringify(parsed.data), Date.now());
    this.cache = parsed.data;
    return parsed.data;
  }

  reset(): AppSettings {
    sqliteDb.prepare(`DELETE FROM app_settings WHERE key=?`).run(KEY);
    this.cache = undefined;
    return this.get();
  }
}
