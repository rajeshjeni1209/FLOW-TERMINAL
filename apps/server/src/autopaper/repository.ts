import type { AutoPaperEvent, AutoPaperExit, AutoPaperSettings, AutoPaperTrade } from '@flow/shared';
import { sqliteDb } from '../db/database.js';

/** Module-owned tables for the auto PAPER engine. Paper ledger only — nothing here relates to real orders. */
sqliteDb.exec(`CREATE TABLE IF NOT EXISTS autopaper_settings (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS autopaper_trades (
  id INTEGER PRIMARY KEY AUTOINCREMENT, underlying_id INTEGER NOT NULL, underlying_name TEXT NOT NULL, trade_date TEXT NOT NULL,
  side TEXT NOT NULL, option_id INTEGER NOT NULL, option_symbol TEXT, strike INTEGER NOT NULL, expiry TEXT NOT NULL,
  lots INTEGER NOT NULL, lot_size INTEGER NOT NULL, qty INTEGER NOT NULL, entry_at INTEGER NOT NULL, entry_price INTEGER NOT NULL,
  index_entry INTEGER NOT NULL, stop INTEGER NOT NULL, target INTEGER NOT NULL, band TEXT NOT NULL, status TEXT NOT NULL,
  exit_at INTEGER, exit_price INTEGER, index_exit INTEGER, exit_reason TEXT, gross REAL, charges REAL, net REAL, setup_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_autopaper_trades_day ON autopaper_trades(trade_date);
CREATE TABLE IF NOT EXISTS autopaper_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, trade_date TEXT NOT NULL, underlying_id INTEGER, type TEXT NOT NULL, message TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_autopaper_events_day ON autopaper_events(trade_date);`);

export const DEFAULT_SETTINGS: AutoPaperSettings = {
  enabled: false, underlyings: [], lots: 1, maxTradesPerDay: 2, maxDailyLoss: 3000, stopAfterLosses: 2,
  slippagePct: 0.5, windowStart: '09:30', windowEnd: '11:00', exitTime: '15:15', dayOverride: null
};

type TradeRow = Record<string, unknown>;
const toTrade = (r: TradeRow): AutoPaperTrade => ({
  id: r.id as number, underlyingId: r.underlying_id as number, underlyingName: r.underlying_name as string, tradeDate: r.trade_date as string,
  side: r.side as 'CE' | 'PE', optionId: r.option_id as number, optionSymbol: (r.option_symbol as string | null) ?? null, strike: r.strike as number,
  expiry: r.expiry as string, lots: r.lots as number, lotSize: r.lot_size as number, qty: r.qty as number, entryAt: r.entry_at as number,
  entryPrice: r.entry_price as number, indexEntry: r.index_entry as number, stop: r.stop as number, target: r.target as number, band: r.band as string,
  status: r.status as 'OPEN' | 'CLOSED', exitAt: (r.exit_at as number | null) ?? null, exitPrice: (r.exit_price as number | null) ?? null,
  indexExit: (r.index_exit as number | null) ?? null, exitReason: (r.exit_reason as AutoPaperExit | null) ?? null,
  gross: (r.gross as number | null) ?? null, charges: (r.charges as number | null) ?? null, net: (r.net as number | null) ?? null
});

export class AutoPaperRepository {
  settings(): AutoPaperSettings {
    const row = sqliteDb.prepare('SELECT json FROM autopaper_settings WHERE id = 1').get() as { json: string } | undefined;
    return row ? { ...DEFAULT_SETTINGS, ...JSON.parse(row.json) as Partial<AutoPaperSettings> } : { ...DEFAULT_SETTINGS };
  }

  saveSettings(s: AutoPaperSettings): void {
    sqliteDb.prepare('INSERT INTO autopaper_settings (id, json, updated_at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at')
      .run(JSON.stringify(s), Date.now());
  }

  open(t: Omit<AutoPaperTrade, 'id' | 'status' | 'exitAt' | 'exitPrice' | 'indexExit' | 'exitReason' | 'gross' | 'charges' | 'net'>, setup: unknown): AutoPaperTrade {
    const info = sqliteDb.prepare(`INSERT INTO autopaper_trades (underlying_id, underlying_name, trade_date, side, option_id, option_symbol, strike, expiry, lots, lot_size, qty,
      entry_at, entry_price, index_entry, stop, target, band, status, setup_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', ?)`)
      .run(t.underlyingId, t.underlyingName, t.tradeDate, t.side, t.optionId, t.optionSymbol, t.strike, t.expiry, t.lots, t.lotSize, t.qty,
        t.entryAt, t.entryPrice, t.indexEntry, t.stop, t.target, t.band, JSON.stringify(setup));
    return this.trade(Number(info.lastInsertRowid))!;
  }

  close(id: number, x: { exitAt: number; exitPrice: number; indexExit: number | null; exitReason: AutoPaperExit; gross: number; charges: number; net: number }): void {
    sqliteDb.prepare(`UPDATE autopaper_trades SET status = 'CLOSED', exit_at = ?, exit_price = ?, index_exit = ?, exit_reason = ?, gross = ?, charges = ?, net = ? WHERE id = ? AND status = 'OPEN'`)
      .run(x.exitAt, x.exitPrice, x.indexExit, x.exitReason, x.gross, x.charges, x.net, id);
  }

  trade(id: number): AutoPaperTrade | null {
    const r = sqliteDb.prepare('SELECT * FROM autopaper_trades WHERE id = ?').get(id) as TradeRow | undefined;
    return r ? toTrade(r) : null;
  }

  openTrades(): AutoPaperTrade[] { return (sqliteDb.prepare("SELECT * FROM autopaper_trades WHERE status = 'OPEN' ORDER BY entry_at").all() as TradeRow[]).map(toTrade); }
  tradesOn(date: string): AutoPaperTrade[] { return (sqliteDb.prepare('SELECT * FROM autopaper_trades WHERE trade_date = ? ORDER BY entry_at').all(date) as TradeRow[]).map(toTrade); }
  recent(limit: number): AutoPaperTrade[] { return (sqliteDb.prepare('SELECT * FROM autopaper_trades ORDER BY entry_at DESC LIMIT ?').all(limit) as TradeRow[]).map(toTrade); }
  closed(): AutoPaperTrade[] { return (sqliteDb.prepare("SELECT * FROM autopaper_trades WHERE status = 'CLOSED' ORDER BY exit_at").all() as TradeRow[]).map(toTrade); }

  event(at: number, tradeDate: string, underlyingId: number | null, type: string, message: string): void {
    sqliteDb.prepare('INSERT INTO autopaper_events (at, trade_date, underlying_id, type, message) VALUES (?, ?, ?, ?, ?)').run(at, tradeDate, underlyingId, type, message);
  }

  events(date: string): AutoPaperEvent[] {
    return (sqliteDb.prepare('SELECT id, at, trade_date AS tradeDate, underlying_id AS underlyingId, type, message FROM autopaper_events WHERE trade_date = ? ORDER BY at DESC, id DESC').all(date)) as AutoPaperEvent[];
  }

  /** IST dates on which the engine ran during the session (a RUNNING event is written once per day). */
  paperDays(): number { return (sqliteDb.prepare("SELECT COUNT(DISTINCT trade_date) AS n FROM autopaper_events WHERE type = 'RUNNING'").get() as { n: number }).n; }
  ranOn(date: string): boolean { return !!sqliteDb.prepare("SELECT 1 FROM autopaper_events WHERE type = 'RUNNING' AND trade_date = ?").get(date); }
}
