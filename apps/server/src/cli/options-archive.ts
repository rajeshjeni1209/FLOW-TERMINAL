/*
 * Archive option premium candles locally before Sahi drops expired contracts.
 *   npm run options:archive -- --underlying 736320 [--band 15] [--expiries 2] [--size 5m] [--days 45]
 * Run daily after the close. Each run upserts the nearest expiries' strikes within ±band of the current ATM (CE + PE).
 * Spot = latest cached index candle close (run a backtest/sync first, or keep the chart open once).
 */
import { CANDLE_SIZES, type CandleSize } from '@flow/shared';
import { sqliteDb } from '../db/database.js';
import { SahiAuthService } from '../infrastructure/SahiAuthService.js';
import { SahiRestMarketDataProvider } from '../infrastructure/SahiRestMarketDataProvider.js';
import { syncCandles } from '../backtest/history.js';
import { archiveOptionCandles } from '../strategy/options.js';
import { SahiInstrumentProvider } from '../infrastructure/SahiInstrumentProvider.js';

const args = process.argv.slice(2);
const opt = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const underlyingId = Number(opt('underlying') ?? NaN);
if (!Number.isSafeInteger(underlyingId)) { console.error('Usage: npm run options:archive -- --underlying <instrumentId> [--band 15] [--expiries 2] [--size 5m] [--days 45]'); process.exit(1); }
const size = (opt('size') ?? '5m') as CandleSize;
if (!(CANDLE_SIZES as readonly string[]).includes(size)) { console.error(`Unknown size ${size}`); process.exit(1); }

const rest = new SahiRestMarketDataProvider(new SahiAuthService());
// Today's scrip master first, so newly listed contracts are known (the local table keeps expired ones).
const imported = await new SahiInstrumentProvider().refreshIfStale();
if (imported) console.log(`Scrip master refreshed: ${imported} instruments`);
const now = Date.now();
const fromMs = now - Number(opt('days') ?? 45) * 86_400_000;

// Spot from the freshest cached candle of the underlying (any size); refresh 1d if nothing is cached.
let spot = (sqliteDb.prepare(`SELECT close FROM candles WHERE instrument_id=? ORDER BY timestamp DESC LIMIT 1`).get(underlyingId) as { close: number } | undefined)?.close;
if (!spot) { await syncCandles(rest, underlyingId, '1d', now - 10 * 86_400_000, now); spot = (sqliteDb.prepare(`SELECT close FROM candles WHERE instrument_id=? ORDER BY timestamp DESC LIMIT 1`).get(underlyingId) as { close: number } | undefined)?.close; }
if (!spot) { console.error(`No candles for #${underlyingId} — cannot find ATM`); process.exit(1); }

const t0 = Date.now();
const result = await archiveOptionCandles(rest, {
  underlyingId, spotPaise: spot, size, band: Number(opt('band') ?? 15), expiries: Number(opt('expiries') ?? 2), fromMs, toMs: now,
  sync: async id => { const n = await syncCandles(rest, id, size, fromMs, now); await new Promise(r => setTimeout(r, 1100)); return n; },
  log: m => console.log(m)
});
console.log(`Archived ${result.contracts} contracts, ${result.candles} ${size} candles in ${Math.round((Date.now() - t0) / 1000)} s (spot ₹${(spot / 100).toFixed(2)}).`);
