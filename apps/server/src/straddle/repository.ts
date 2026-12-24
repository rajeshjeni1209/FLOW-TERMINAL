import type { StraddleEvent, StraddleLeg, StraddleLegExit, StraddleLegRole, StraddlePosition, StraddleSettings, StraddleVariant } from '@flow/shared';
import { sqliteDb } from '../db/database.js';

/** Module-owned tables for the expiry-day straddle PAPER engine. Paper ledger only — nothing here relates to real orders. */
sqliteDb.exec(`CREATE TABLE IF NOT EXISTS straddle_settings (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS straddle_positions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, underlying_id INTEGER NOT NULL, underlying_name TEXT NOT NULL, trade_date TEXT NOT NULL, expiry TEXT NOT NULL,
  lots INTEGER NOT NULL, lot_size INTEGER NOT NULL, qty INTEGER NOT NULL, entry_at INTEGER NOT NULL, index_entry INTEGER NOT NULL,
  status TEXT NOT NULL, exit_at INTEGER, gross REAL, charges REAL, net REAL
);
CREATE INDEX IF NOT EXISTS idx_straddle_positions_day ON straddle_positions(trade_date, underlying_id);
CREATE TABLE IF NOT EXISTS straddle_legs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, position_id INTEGER NOT NULL, option_id INTEGER NOT NULL, option_symbol TEXT, option_type TEXT NOT NULL,
  strike INTEGER NOT NULL, entry_price INTEGER NOT NULL, stop_price INTEGER NOT NULL, status TEXT NOT NULL,
  exit_at INTEGER, exit_price INTEGER, exit_reason TEXT, gross REAL, charges REAL
);
CREATE INDEX IF NOT EXISTS idx_straddle_legs_position ON straddle_legs(position_id);
CREATE TABLE IF NOT EXISTS straddle_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, trade_date TEXT NOT NULL, underlying_id INTEGER, type TEXT NOT NULL, message TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_straddle_events_day ON straddle_events(trade_date);`);
// Wings (2026-12-19): legs gained a role; rows written before that are the sold ATM legs.
if (!(sqliteDb.prepare('PRAGMA table_info(straddle_legs)').all() as { name: string }[]).some(c => c.name === 'role'))
  sqliteDb.exec("ALTER TABLE straddle_legs ADD COLUMN role TEXT NOT NULL DEFAULT 'SHORT'");
// Variant B (2026-12-24): positions gained a variant; rows written before that are the main rule (A).
if (!(sqliteDb.prepare('PRAGMA table_info(straddle_positions)').all() as { name: string }[]).some(c => c.name === 'variant'))
  sqliteDb.exec("ALTER TABLE straddle_positions ADD COLUMN variant TEXT NOT NULL DEFAULT 'A'");

/**
 * Defaults = the rerun study's steadier variant (2026-12-19): 09:20 entry, 30 % stop per leg, 15:15 exit, 0.5 % slippage,
 * plus ±8-strike wings sold with their leg's stop (hedged grid, 2026-12-19: best hedged config on both indices).
 * Variant B (straddle grid, 2026-12-24): 11:00 strangle ±1 strike, 30 % leg stop — on by default next to the main rule.
 */
export const DEFAULT_STRADDLE_SETTINGS: StraddleSettings = {
  enabled: false, underlyings: [], lots: 1, stopPct: 30, entryTime: '09:20', exitTime: '15:15', slippagePct: 0.5, wingSteps: 8,
  variantB: { enabled: true, entryTime: '11:00', strikeOffset: 1, stopPct: 30 }
};

type Row = Record<string, unknown>;
const toLeg = (r: Row): StraddleLeg => ({
  id: r.id as number, positionId: r.position_id as number, optionId: r.option_id as number, optionSymbol: (r.option_symbol as string | null) ?? null,
  optionType: r.option_type as 'CE' | 'PE', role: ((r.role as string | undefined) ?? 'SHORT') as StraddleLegRole, strike: r.strike as number, entryPrice: r.entry_price as number, stopPrice: r.stop_price as number,
  status: r.status as 'OPEN' | 'CLOSED', exitAt: (r.exit_at as number | null) ?? null, exitPrice: (r.exit_price as number | null) ?? null,
  exitReason: (r.exit_reason as StraddleLegExit | null) ?? null, gross: (r.gross as number | null) ?? null, charges: (r.charges as number | null) ?? null
});

export class StraddleRepository {
  settings(): StraddleSettings {
    const row = sqliteDb.prepare('SELECT json FROM straddle_settings WHERE id = 1').get() as { json: string } | undefined;
    const saved = row ? JSON.parse(row.json) as Partial<StraddleSettings> : {};
    return { ...DEFAULT_STRADDLE_SETTINGS, ...saved, variantB: { ...DEFAULT_STRADDLE_SETTINGS.variantB, ...(saved.variantB ?? {}) } };
  }

  saveSettings(s: StraddleSettings): void {
    sqliteDb.prepare('INSERT INTO straddle_settings (id, json, updated_at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at')
      .run(JSON.stringify(s), Date.now());
  }

  /** Opens a position and its legs in one transaction. */
  open(p: Pick<StraddlePosition, 'variant' | 'underlyingId' | 'underlyingName' | 'tradeDate' | 'expiry' | 'lots' | 'lotSize' | 'qty' | 'entryAt' | 'indexEntry'>,
    legs: Pick<StraddleLeg, 'optionId' | 'optionSymbol' | 'optionType' | 'role' | 'strike' | 'entryPrice' | 'stopPrice'>[]): StraddlePosition {
    const id = sqliteDb.transaction(() => {
      const info = sqliteDb.prepare(`INSERT INTO straddle_positions (variant, underlying_id, underlying_name, trade_date, expiry, lots, lot_size, qty, entry_at, index_entry, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN')`).run(p.variant, p.underlyingId, p.underlyingName, p.tradeDate, p.expiry, p.lots, p.lotSize, p.qty, p.entryAt, p.indexEntry);
      const pid = Number(info.lastInsertRowid);
      const ins = sqliteDb.prepare(`INSERT INTO straddle_legs (position_id, option_id, option_symbol, option_type, role, strike, entry_price, stop_price, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'OPEN')`);
      for (const l of legs) ins.run(pid, l.optionId, l.optionSymbol, l.optionType, l.role, l.strike, l.entryPrice, l.stopPrice);
      return pid;
    })();
    return this.position(id)!;
  }

  closeLeg(id: number, x: { exitAt: number; exitPrice: number; exitReason: StraddleLegExit; gross: number; charges: number }): void {
    sqliteDb.prepare(`UPDATE straddle_legs SET status = 'CLOSED', exit_at = ?, exit_price = ?, exit_reason = ?, gross = ?, charges = ? WHERE id = ? AND status = 'OPEN'`)
      .run(x.exitAt, x.exitPrice, x.exitReason, x.gross, x.charges, id);
  }

  closePosition(id: number, x: { exitAt: number; gross: number; charges: number; net: number }): void {
    sqliteDb.prepare(`UPDATE straddle_positions SET status = 'CLOSED', exit_at = ?, gross = ?, charges = ?, net = ? WHERE id = ? AND status = 'OPEN'`)
      .run(x.exitAt, x.gross, x.charges, x.net, id);
  }

  private withLegs(r: Row): StraddlePosition {
    const legs = (sqliteDb.prepare('SELECT * FROM straddle_legs WHERE position_id = ? ORDER BY role, option_type').all(r.id) as Row[]).map(toLeg);
    return {
      id: r.id as number, variant: ((r.variant as string | undefined) ?? 'A') as StraddleVariant, underlyingId: r.underlying_id as number, underlyingName: r.underlying_name as string, tradeDate: r.trade_date as string,
      expiry: r.expiry as string, lots: r.lots as number, lotSize: r.lot_size as number, qty: r.qty as number, entryAt: r.entry_at as number,
      indexEntry: r.index_entry as number, status: r.status as 'OPEN' | 'CLOSED', exitAt: (r.exit_at as number | null) ?? null,
      gross: (r.gross as number | null) ?? null, charges: (r.charges as number | null) ?? null, net: (r.net as number | null) ?? null, legs
    };
  }

  position(id: number): StraddlePosition | null {
    const r = sqliteDb.prepare('SELECT * FROM straddle_positions WHERE id = ?').get(id) as Row | undefined;
    return r ? this.withLegs(r) : null;
  }
  openPositions(): StraddlePosition[] { return (sqliteDb.prepare("SELECT * FROM straddle_positions WHERE status = 'OPEN' ORDER BY entry_at").all() as Row[]).map(r => this.withLegs(r)); }
  positionOn(underlyingId: number, date: string, variant: StraddleVariant = 'A'): boolean {
    return !!sqliteDb.prepare('SELECT 1 FROM straddle_positions WHERE underlying_id = ? AND trade_date = ? AND variant = ?').get(underlyingId, date, variant);
  }
  recent(limit: number): StraddlePosition[] { return (sqliteDb.prepare('SELECT * FROM straddle_positions ORDER BY entry_at DESC LIMIT ?').all(limit) as Row[]).map(r => this.withLegs(r)); }
  /** Per closed position (exit order): its short legs' net = the result without wings. */
  closedShortOnlyNets(variant: StraddleVariant = 'A'): number[] {
    return (sqliteDb.prepare(`SELECT SUM(COALESCE(l.gross, 0) - COALESCE(l.charges, 0)) AS net FROM straddle_positions p JOIN straddle_legs l ON l.position_id = p.id
      WHERE p.status = 'CLOSED' AND p.variant = ? AND l.role = 'SHORT' GROUP BY p.id ORDER BY p.exit_at`).all(variant) as { net: number }[]).map(r => r.net);
  }
  closedNets(variant: StraddleVariant = 'A'): number[] { return (sqliteDb.prepare("SELECT net FROM straddle_positions WHERE status = 'CLOSED' AND variant = ? ORDER BY exit_at").all(variant) as { net: number }[]).map(r => r.net); }

  event(at: number, tradeDate: string, underlyingId: number | null, type: string, message: string): void {
    sqliteDb.prepare('INSERT INTO straddle_events (at, trade_date, underlying_id, type, message) VALUES (?, ?, ?, ?, ?)').run(at, tradeDate, underlyingId, type, message);
  }
  events(date: string): StraddleEvent[] {
    return sqliteDb.prepare('SELECT id, at, trade_date AS tradeDate, underlying_id AS underlyingId, type, message FROM straddle_events WHERE trade_date = ? ORDER BY at DESC, id DESC').all(date) as StraddleEvent[];
  }
}
