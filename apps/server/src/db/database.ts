import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { config } from '../config.js';

const dbPath = config.FLOW_DB_PATH;
if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });
const sqlite = new Database(dbPath);
sqlite.pragma('journal_mode = WAL');
sqlite.pragma('synchronous = NORMAL');
sqlite.pragma('foreign_keys = ON');

sqlite.exec(`
CREATE TABLE IF NOT EXISTS instruments (
 id INTEGER PRIMARY KEY, isin TEXT, symbol TEXT, company_name TEXT, series TEXT, underlying_symbol TEXT,
 exchange TEXT, segment TEXT, token INTEGER, instrument_type TEXT, option_type TEXT, expiry_date TEXT,
 strike_price INTEGER, lot_size INTEGER, tick_size INTEGER, freeze_quantity INTEGER, price_precision INTEGER,
 price_multiplier INTEGER, imported_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS ticks (
 id INTEGER PRIMARY KEY AUTOINCREMENT, instrument_id INTEGER NOT NULL, exchange_segment INTEGER NOT NULL,
 instrument_type INTEGER NOT NULL, last_trade_price_paise INTEGER NOT NULL, last_trade_time INTEGER,
 received_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ticks_instrument_received ON ticks(instrument_id, received_at);
CREATE INDEX IF NOT EXISTS idx_instruments_symbol ON instruments(symbol);
CREATE INDEX IF NOT EXISTS idx_instruments_underlying ON instruments(underlying_symbol, instrument_type);
CREATE TABLE IF NOT EXISTS candles (
 id INTEGER PRIMARY KEY AUTOINCREMENT, instrument_id INTEGER NOT NULL, size TEXT NOT NULL,
 timestamp INTEGER NOT NULL, open INTEGER NOT NULL, high INTEGER NOT NULL, low INTEGER NOT NULL,
 close INTEGER NOT NULL, volume INTEGER NOT NULL, open_interest INTEGER, received_at INTEGER NOT NULL,
 UNIQUE(instrument_id, size, timestamp)
);
CREATE INDEX IF NOT EXISTS idx_candles_lookup ON candles(instrument_id, size, timestamp);
CREATE TABLE IF NOT EXISTS option_snapshots (
 id INTEGER PRIMARY KEY AUTOINCREMENT, underlying_id INTEGER NOT NULL, expiry TEXT NOT NULL,
 payload TEXT NOT NULL, received_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_option_snapshots_lookup ON option_snapshots(underlying_id, expiry, received_at);
CREATE TABLE IF NOT EXISTS watchlists (
 id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS watchlist_items (
 watchlist_id INTEGER NOT NULL, instrument_id INTEGER NOT NULL,
 added_at INTEGER NOT NULL,
 PRIMARY KEY(watchlist_id, instrument_id),
 FOREIGN KEY(watchlist_id) REFERENCES watchlists(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS analytics_signals (
 id INTEGER PRIMARY KEY AUTOINCREMENT, instrument_id INTEGER NOT NULL, direction TEXT NOT NULL,
 score INTEGER NOT NULL, reasons TEXT NOT NULL, invalidation TEXT, computed_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS alerts (
 id INTEGER PRIMARY KEY AUTOINCREMENT, instrument_id INTEGER NOT NULL, condition_json TEXT NOT NULL,
 enabled INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS paper_accounts (
 id INTEGER PRIMARY KEY CHECK(id=1), cash_paise INTEGER NOT NULL, starting_cash_paise INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS paper_positions (
 instrument_id INTEGER PRIMARY KEY, quantity INTEGER NOT NULL, average_price_paise INTEGER NOT NULL,
 updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS paper_orders (
 id INTEGER PRIMARY KEY AUTOINCREMENT, instrument_id INTEGER NOT NULL, side TEXT NOT NULL,
 quantity INTEGER NOT NULL, price_paise INTEGER NOT NULL, status TEXT NOT NULL,
 created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS journal_entries (
 id INTEGER PRIMARY KEY AUTOINCREMENT, instrument_id INTEGER NOT NULL, thesis TEXT NOT NULL,
 action TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS strategies (
 id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, config_json TEXT NOT NULL,
 created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS strategy_evaluations (
 id INTEGER PRIMARY KEY AUTOINCREMENT, strategy_id INTEGER, instrument_id INTEGER NOT NULL, mode TEXT NOT NULL,
 signal TEXT NOT NULL, score REAL NOT NULL, freshness TEXT NOT NULL, candle_time INTEGER, evaluated_at INTEGER NOT NULL,
 result_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_strategy_evaluations ON strategy_evaluations(strategy_id, evaluated_at);
CREATE TABLE IF NOT EXISTS strategy_backtests (
 id INTEGER PRIMARY KEY AUTOINCREMENT, strategy_id INTEGER, instrument_id INTEGER NOT NULL, timeframe TEXT NOT NULL,
 config_json TEXT NOT NULL, settings_json TEXT NOT NULL, summary_json TEXT NOT NULL, result_json TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_strategy_backtests ON strategy_backtests(strategy_id, created_at);
CREATE TABLE IF NOT EXISTS forward_tests (
 strategy_id INTEGER PRIMARY KEY, enabled INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS forward_signals (
 id INTEGER PRIMARY KEY AUTOINCREMENT, strategy_id INTEGER NOT NULL, instrument_id INTEGER NOT NULL, trade_date TEXT NOT NULL,
 candle_time INTEGER NOT NULL, signal_time INTEGER NOT NULL, evaluated_at INTEGER NOT NULL, latency_ms INTEGER NOT NULL,
 direction TEXT NOT NULL, score REAL NOT NULL, overlap INTEGER NOT NULL, signal_json TEXT NOT NULL, outcome_json TEXT,
 status TEXT NOT NULL, updated_at INTEGER NOT NULL,
 UNIQUE(strategy_id, candle_time)
);
CREATE INDEX IF NOT EXISTS idx_forward_signals_day ON forward_signals(trade_date, strategy_id);
CREATE TABLE IF NOT EXISTS forward_events (
 id INTEGER PRIMARY KEY AUTOINCREMENT, time INTEGER NOT NULL, trade_date TEXT NOT NULL, type TEXT NOT NULL,
 strategy_id INTEGER, details_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_forward_events_day ON forward_events(trade_date, type);
CREATE TABLE IF NOT EXISTS auth_tokens (
 provider TEXT PRIMARY KEY, access_token TEXT NOT NULL, expires_at INTEGER NOT NULL, scope TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS backtest_runs (
 id INTEGER PRIMARY KEY AUTOINCREMENT, instrument_id INTEGER NOT NULL, size TEXT NOT NULL,
 parameters_json TEXT NOT NULL, result_json TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS app_settings (
 key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sectors (
 symbol TEXT PRIMARY KEY, industry TEXT NOT NULL, source TEXT NOT NULL, fetched_at INTEGER NOT NULL
);
-- One row per F&O stock per minute: the state at the end of that minute. source = LIVE (stream) or BACKFILL (Sahi 1m candles).
CREATE TABLE IF NOT EXISTS market_flow_snapshots (
 trade_date TEXT NOT NULL, minute INTEGER NOT NULL, instrument_id INTEGER NOT NULL,
 ltp INTEGER NOT NULL, prev_close INTEGER, volume INTEGER,
 fut_ltp INTEGER, fut_prev_close INTEGER, fut_oi INTEGER, fut_prev_oi INTEGER,
 source TEXT NOT NULL,
 PRIMARY KEY (trade_date, minute, instrument_id)
) WITHOUT ROWID;
-- Order blocks as first detected (never rewritten): zone, BOS and confirmation time. Only tested_at / broken_at are
-- filled in later, once. params = the detection settings, so zones from other settings are kept apart.
CREATE TABLE IF NOT EXISTS order_blocks (
 instrument_id INTEGER NOT NULL, size TEXT NOT NULL, side TEXT NOT NULL, ob_time INTEGER NOT NULL, params TEXT NOT NULL,
 top INTEGER NOT NULL, bottom INTEGER NOT NULL, bos_time INTEGER NOT NULL, confirmed_at INTEGER NOT NULL,
 swing_price INTEGER NOT NULL, move_atr REAL NOT NULL, tested_at INTEGER, broken_at INTEGER, first_seen_at INTEGER NOT NULL,
 PRIMARY KEY (instrument_id, size, side, ob_time, params)
) WITHOUT ROWID;
-- Average daily volume per stock over the last N (= days) completed sessions, computed once per IST day (heatmap, scanner).
CREATE TABLE IF NOT EXISTS volume_averages (
 instrument_id INTEGER NOT NULL, trade_date TEXT NOT NULL, days INTEGER NOT NULL,
 avg_volume REAL, used_days INTEGER NOT NULL, computed_at INTEGER NOT NULL,
 PRIMARY KEY (instrument_id, trade_date, days)
) WITHOUT ROWID;
`);

export const sqliteDb = sqlite;
export const db = drizzle(sqlite);
