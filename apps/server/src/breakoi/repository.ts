import type { BreakOiDay, BreakOiDayStatus, BreakOiEvent, BreakOiExit, BreakOiPosition, BreakOiSettings } from '@flow/shared';
import { sqliteDb } from '../db/database.js';

/** Module-owned tables for the range-break + OI PAPER engine. Paper ledger only — nothing here relates to real orders. */
sqliteDb.exec(`CREATE TABLE IF NOT EXISTS breakoi_settings (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS breakoi_days (
  underlying_id INTEGER NOT NULL, trade_date TEXT NOT NULL, status TEXT NOT NULL, range_high INTEGER, range_low INTEGER,
  build_up_pct REAL, pcr REAL, contracts INTEGER NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL,
  PRIMARY KEY (underlying_id, trade_date)
);
CREATE TABLE IF NOT EXISTS breakoi_positions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, underlying_id INTEGER NOT NULL, underlying_name TEXT NOT NULL, trade_date TEXT NOT NULL,
  direction TEXT NOT NULL, build_up_pct REAL NOT NULL, option_id INTEGER NOT NULL, option_symbol TEXT, option_type TEXT NOT NULL,
  strike INTEGER NOT NULL, expiry TEXT NOT NULL, lots INTEGER NOT NULL, lot_size INTEGER NOT NULL, qty INTEGER NOT NULL,
  index_entry INTEGER NOT NULL, entry_at INTEGER NOT NULL, entry_price INTEGER NOT NULL, stop_price INTEGER NOT NULL, status TEXT NOT NULL,
  exit_at INTEGER, exit_price INTEGER, exit_reason TEXT, gross REAL, charges REAL, net REAL
);
CREATE INDEX IF NOT EXISTS idx_breakoi_positions_day ON breakoi_positions(trade_date, underlying_id);
CREATE TABLE IF NOT EXISTS breakoi_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, trade_date TEXT NOT NULL, underlying_id INTEGER, type TEXT NOT NULL, message TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_breakoi_events_day ON breakoi_events(trade_date);`);

/**
 * Defaults = the study's best cell that held in 2025–26 on both indices (2026-12-24): 11:00 range, OI from 09:20 on ATM ± 5,
 * |build-up| ≥ 9 % (the pooled 2021–24 median, the same for every instrument), +30 % premium stop, 15:15 exit.
 */
export const DEFAULT_BREAKOI_SETTINGS: BreakOiSettings = {
  enabled: true, underlyings: [], lots: 1, rangeEnd: '11:00', baselineTime: '09:20', band: 5, minBuildUpPct: 9,
  lastBreak: '14:30', stopPct: 30, exitTime: '15:15', slippagePct: 0.5
};

type Row = Record<string, unknown>;
const n = (v: unknown) => (v as number | null) ?? null;
const toPosition = (r: Row): BreakOiPosition => ({
  id: r.id as number, underlyingId: r.underlying_id as number, underlyingName: r.underlying_name as string, tradeDate: r.trade_date as string,
  direction: r.direction as 'UP' | 'DOWN', buildUpPct: r.build_up_pct as number, optionId: r.option_id as number, optionSymbol: (r.option_symbol as string | null) ?? null,
  optionType: r.option_type as 'CE' | 'PE', strike: r.strike as number, expiry: r.expiry as string, lots: r.lots as number, lotSize: r.lot_size as number,
  qty: r.qty as number, indexEntry: r.index_entry as number, entryAt: r.entry_at as number, entryPrice: r.entry_price as number, stopPrice: r.stop_price as number,
  status: r.status as 'OPEN' | 'CLOSED', exitAt: n(r.exit_at), exitPrice: n(r.exit_price), exitReason: (r.exit_reason as BreakOiExit | null) ?? null,
  gross: n(r.gross), charges: n(r.charges), net: n(r.net)
});
const toDay = (r: Row): BreakOiDay => ({
  underlyingId: r.underlying_id as number, tradeDate: r.trade_date as string, status: r.status as BreakOiDayStatus, rangeHigh: n(r.range_high), rangeLow: n(r.range_low),
  buildUpPct: n(r.build_up_pct), pcr: n(r.pcr), contracts: r.contracts as number, note: r.note as string
});

export class BreakOiRepository {
  /** `fallbackUnderlyings` fills the instrument list until settings are first saved. */
  settings(fallbackUnderlyings: () => number[] = () => []): BreakOiSettings {
    const row = sqliteDb.prepare('SELECT json FROM breakoi_settings WHERE id = 1').get() as { json: string } | undefined;
    if (!row) return { ...DEFAULT_BREAKOI_SETTINGS, underlyings: fallbackUnderlyings() };
    return { ...DEFAULT_BREAKOI_SETTINGS, ...(JSON.parse(row.json) as Partial<BreakOiSettings>) };
  }

  saveSettings(s: BreakOiSettings): void {
    sqliteDb.prepare('INSERT INTO breakoi_settings (id, json, updated_at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at')
      .run(JSON.stringify(s), Date.now());
  }

  day(underlyingId: number, date: string): BreakOiDay | null {
    const r = sqliteDb.prepare('SELECT * FROM breakoi_days WHERE underlying_id = ? AND trade_date = ?').get(underlyingId, date) as Row | undefined;
    return r ? toDay(r) : null;
  }

  saveDay(d: BreakOiDay): void {
    sqliteDb.prepare(`INSERT INTO breakoi_days (underlying_id, trade_date, status, range_high, range_low, build_up_pct, pcr, contracts, note, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(underlying_id, trade_date) DO UPDATE SET status = excluded.status, range_high = excluded.range_high,
      range_low = excluded.range_low, build_up_pct = excluded.build_up_pct, pcr = excluded.pcr, contracts = excluded.contracts, note = excluded.note, updated_at = excluded.updated_at`)
      .run(d.underlyingId, d.tradeDate, d.status, d.rangeHigh, d.rangeLow, d.buildUpPct, d.pcr, d.contracts, d.note, Date.now());
  }

  open(p: Omit<BreakOiPosition, 'id' | 'status' | 'exitAt' | 'exitPrice' | 'exitReason' | 'gross' | 'charges' | 'net'>): BreakOiPosition {
    const info = sqliteDb.prepare(`INSERT INTO breakoi_positions (underlying_id, underlying_name, trade_date, direction, build_up_pct, option_id, option_symbol, option_type,
      strike, expiry, lots, lot_size, qty, index_entry, entry_at, entry_price, stop_price, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN')`)
      .run(p.underlyingId, p.underlyingName, p.tradeDate, p.direction, p.buildUpPct, p.optionId, p.optionSymbol, p.optionType, p.strike, p.expiry,
        p.lots, p.lotSize, p.qty, p.indexEntry, p.entryAt, p.entryPrice, p.stopPrice);
    return this.position(Number(info.lastInsertRowid))!;
  }

  close(id: number, x: { exitAt: number; exitPrice: number; exitReason: BreakOiExit; gross: number; charges: number }): void {
    sqliteDb.prepare(`UPDATE breakoi_positions SET status = 'CLOSED', exit_at = ?, exit_price = ?, exit_reason = ?, gross = ?, charges = ?, net = ? WHERE id = ? AND status = 'OPEN'`)
      .run(x.exitAt, x.exitPrice, x.exitReason, x.gross, x.charges, x.gross - x.charges, id);
  }

  position(id: number): BreakOiPosition | null {
    const r = sqliteDb.prepare('SELECT * FROM breakoi_positions WHERE id = ?').get(id) as Row | undefined;
    return r ? toPosition(r) : null;
  }
  openPositions(): BreakOiPosition[] { return (sqliteDb.prepare("SELECT * FROM breakoi_positions WHERE status = 'OPEN' ORDER BY entry_at").all() as Row[]).map(toPosition); }
  recent(limit: number): BreakOiPosition[] { return (sqliteDb.prepare('SELECT * FROM breakoi_positions ORDER BY entry_at DESC LIMIT ?').all(limit) as Row[]).map(toPosition); }
  closedNets(): number[] { return (sqliteDb.prepare("SELECT net FROM breakoi_positions WHERE status = 'CLOSED' ORDER BY exit_at").all() as { net: number }[]).map(r => r.net); }

  event(at: number, tradeDate: string, underlyingId: number | null, type: string, message: string): void {
    sqliteDb.prepare('INSERT INTO breakoi_events (at, trade_date, underlying_id, type, message) VALUES (?, ?, ?, ?, ?)').run(at, tradeDate, underlyingId, type, message);
  }
  events(date: string): BreakOiEvent[] {
    return sqliteDb.prepare('SELECT id, at, trade_date AS tradeDate, underlying_id AS underlyingId, type, message FROM breakoi_events WHERE trade_date = ? ORDER BY at DESC, id DESC').all(date) as BreakOiEvent[];
  }
}
