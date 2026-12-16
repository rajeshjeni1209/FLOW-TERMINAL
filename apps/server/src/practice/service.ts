import { istDayKey, istTimeOnDay, type LevelBar, type PracticeContract, type PracticeDay, type PracticeRange, type PracticeSummary, type PracticeTrade, type PracticeTradeInput } from '@flow/shared';
import { sqliteDb } from '../db/database.js';
import type { SahiRestMarketDataProvider } from '../infrastructure/SahiRestMarketDataProvider.js';
import { CHARGE_PRESETS, orderCharges } from '../backtest/charges.js';
import { optionUniverse, underlyingSymbol } from '../strategy/options.js';
import { dropFilledDays, levelSignals, openingRange, sessionLevels, sessionZones } from '../analysis/levels.js';
import { DatasetStore } from './dataset.js';
import { fiveMinuteBars, practiceFill, practiceFlags, strikeStep } from './practice.js';

sqliteDb.exec(`CREATE TABLE IF NOT EXISTS practice_trades (
  id INTEGER PRIMARY KEY AUTOINCREMENT, instrument_id INTEGER NOT NULL, symbol TEXT NOT NULL, trade_date TEXT NOT NULL, source TEXT NOT NULL,
  type TEXT NOT NULL, strike INTEGER NOT NULL, lots INTEGER NOT NULL, lot_size INTEGER NOT NULL,
  entry_click INTEGER NOT NULL, exit_click INTEGER NOT NULL, entry_minute INTEGER NOT NULL, entry_price INTEGER NOT NULL,
  exit_minute INTEGER NOT NULL, exit_price INTEGER NOT NULL, reason TEXT NOT NULL, gross REAL NOT NULL, charges REAL NOT NULL, net REAL NOT NULL,
  flags_json TEXT NOT NULL, note TEXT, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_practice_trades_day ON practice_trades(instrument_id, trade_date);`);

const WINDOW = { start: '09:30', end: '11:00', maxPerDay: 2 };
const DAY = 86_400_000;
const toBars = (rows: unknown[]): LevelBar[] => (rows as number[][]).filter(r => Array.isArray(r) && r.length >= 5)
  .map(r => ({ timestamp: Number(r[0]), open: Number(r[1]), high: Number(r[2]), low: Number(r[3]), close: Number(r[4]) }))
  .sort((a, b) => a.timestamp - b.timestamp);
const paise = (rupees: number) => Math.round(rupees * 100);
const dayStart = (date: string) => istTimeOnDay(Date.parse(`${date}T12:00:00Z`), '00:00');

/**
 * Practice (paper) trading on a replayed day: the day's index path, the option premiums, the day's support/resistance
 * levels and events, and a server-side journal. Read-only market data; never places an order.
 */
export class PracticeService {
  private dataset = new DatasetStore();
  private dayCache = new Map<string, PracticeDay>();
  constructor(private rest: SahiRestMarketDataProvider) {}

  range(): PracticeRange {
    const dataset = this.dataset.coverage();
    const last = dataset.map(d => d.to).sort().at(-1) ?? null;
    return { dataset, sahiFrom: last ? new Date(Date.parse(last) + 2 * DAY).toISOString().slice(0, 10) : null,
      note: 'Dataset days: nearest-weekly ATM±10 options (validated third-party 1m data). Later days: Sahi index 1m + option contracts known locally (expiry may not be the nearest weekly).' };
  }

  async day(instrumentId: number, date: string): Promise<PracticeDay> {
    const key = `${instrumentId}|${date}`; const hit = this.dayCache.get(key); if (hit) return hit;
    const symbol = await underlyingSymbol(instrumentId, this.rest);
    if (!symbol) throw Object.assign(new Error('This instrument has no listed options — practice needs an index or stock with options.'), { statusCode: 400 });
    const warnings: string[] = []; const start = dayStart(date);
    let source: PracticeDay['source']; let spot: [number, number][] = []; let contracts: PracticeContract[] = []; let expiry: string | null = null;
    const ds = await this.dataset.day(symbol, date);
    if (ds) {
      source = 'DATASET';
      spot = ds.spot.map(([m, p]) => [m, paise(p)]);
      contracts = [...ds.legs].map(([k, rows]) => { const [s, t] = k.split('|'); return { strike: paise(Number(s)), type: t as 'CE' | 'PE', bars: rows.map(([m, o, c]) => [m, paise(o), paise(c)] as [number, number, number]) }; });
      warnings.push('Options: nearest weekly expiry as served by the dataset (third-party, validated against NSE/BSE and Sahi).');
    } else {
      source = 'SAHI';
      const idx = toBars((await this.rest.getCandles(instrumentId, '1m', start, start + DAY - 1, false, false)).candles);
      spot = idx.map(b => [Math.round((b.timestamp - start) / 60_000), b.close] as [number, number]).filter(([m]) => m >= 555 && m <= 929);
      if (!spot.length) throw Object.assign(new Error(`No index data for ${date} (holiday, weekend or outside the available range).`), { statusCode: 404 });
      const universe = optionUniverse(symbol).filter(c => c.expiry >= date);
      expiry = universe.map(c => c.expiry).sort()[0] ?? null;
      if (!expiry) warnings.push('No option contract known locally for this date (Sahi drops expired contracts; IDs are only known from 2026-12-15).');
      else {
        const open = spot[0][1]; const list = universe.filter(c => c.expiry === expiry);
        const step = strikeStep(list.map(c => c.strike)) ?? 1;
        const near = list.filter(c => Math.abs(c.strike - open) <= 4 * step);
        for (const c of near) {
          const rows = toBars((await this.rest.getCandles(c.id, '1m', start, start + DAY - 1, false, false)).candles);
          contracts.push({ strike: c.strike, type: c.optionType, bars: rows.map(b => [Math.round((b.timestamp - start) / 60_000), b.open, b.close] as [number, number, number]).filter(([m]) => m >= 555 && m <= 929) });
        }
        warnings.push(`Options from Sahi: expiry ${expiry}, strikes ±4 around the open — the nearest weekly only if that expiry was the nearest on ${date}.`);
      }
    }
    contracts = contracts.filter(c => c.bars.length).sort((a, b) => a.strike - b.strike || a.type.localeCompare(b.type));
    // Levels: previous session from Sahi daily candles (holiday-filled days dropped), opening range and events from the day's 5m bars.
    const daily = dropFilledDays(toBars((await this.rest.getCandles(instrumentId, '1d', start - 180 * DAY, start - 1, false, false)).candles));
    const prev = daily.filter(d => istDayKey(d.timestamp) < date).at(-1);
    const bars5 = fiveMinuteBars(spot, start);
    const step = strikeStep(contracts.map(c => c.strike));
    let levels = prev ? sessionLevels(prev, openingRange(bars5), step ? step * 10 : null, { low: Math.min(...spot.map(s => s[1])), high: Math.max(...spot.map(s => s[1])) }) : [];
    if (prev) {
      // Swing zones from sessions BEFORE this date only (Sahi 15m exists from ~Aug 2024; earlier days get daily swings only).
      const r15 = toBars((await this.rest.getCandles(instrumentId, '15m', start - 30 * DAY, start - 1, false, false).catch(() => ({ candles: [] as unknown[] }))).candles);
      if (!r15.length) warnings.push('No 15-minute history before this date at Sahi: zones come from daily swings only.');
      levels = [...levels, ...sessionZones(r15, daily, date, prev.close, istDayKey)].sort((a, b) => a.price - b.price);
    }
    if (!prev) warnings.push('Previous session not found — no support/resistance levels.');
    const lotSize = optionUniverse(symbol).map(c => c.lotSize).find((l): l is number => !!l) ?? null;
    if (lotSize) warnings.push(`Lot size ${lotSize} = today's scrip-master lot (historical lot sizes differed).`);
    const value: PracticeDay = { instrumentId, symbol, date, source, expiry, lotSize, spot, contracts, levels, signals: levels.length ? levelSignals(bars5, levels, WINDOW) : [], window: WINDOW, warnings };
    if (this.dayCache.size > 8) this.dayCache.delete(this.dayCache.keys().next().value!);
    this.dayCache.set(key, value);
    return value;
  }

  async record(input: PracticeTradeInput): Promise<PracticeTrade> {
    if (!(input.lots >= 1 && Number.isInteger(input.lots))) throw Object.assign(new Error('lots must be a positive integer'), { statusCode: 400 });
    const d = await this.day(input.instrumentId, input.date);
    const c = d.contracts.find(x => x.strike === input.strike && x.type === input.type);
    if (!c) throw Object.assign(new Error('That strike is not in the recorded data for this day'), { statusCode: 400 });
    const fill = practiceFill(c, input.entryClick, input.exitClick);
    if ('error' in fill) throw Object.assign(new Error(fill.error), { statusCode: 400 });
    const lotSize = d.lotSize ?? 1, qty = input.lots * lotSize;
    const before = (sqliteDb.prepare(`SELECT COUNT(*) n FROM practice_trades WHERE instrument_id=? AND trade_date=?`).get(input.instrumentId, input.date) as { n: number }).n;
    const flags = practiceFlags(input, before, d.window);
    const gross = (fill.exitPrice - fill.entryPrice) / 100 * qty;
    const charges = orderCharges(CHARGE_PRESETS.OPTIONS, 'BUY', fill.entryPrice, qty) + orderCharges(CHARGE_PRESETS.OPTIONS, 'SELL', fill.exitPrice, qty);
    const now = Date.now();
    const r = sqliteDb.prepare(`INSERT INTO practice_trades (instrument_id, symbol, trade_date, source, type, strike, lots, lot_size, entry_click, exit_click,
      entry_minute, entry_price, exit_minute, exit_price, reason, gross, charges, net, flags_json, note, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(input.instrumentId, d.symbol, input.date, d.source, input.type, input.strike, input.lots, lotSize, input.entryClick, input.exitClick,
        fill.entryMinute, fill.entryPrice, fill.exitMinute, fill.exitPrice, input.reason, gross, charges, gross - charges, JSON.stringify(flags), input.note ?? null, now);
    return { ...input, id: Number(r.lastInsertRowid), symbol: d.symbol, source: d.source, lotSize, ...fill, gross, charges, net: gross - charges, flags, createdAt: now };
  }

  list(limit = 200): { trades: PracticeTrade[]; summary: PracticeSummary } {
    const rows = sqliteDb.prepare(`SELECT * FROM practice_trades ORDER BY trade_date DESC, entry_minute DESC, id DESC LIMIT ?`).all(limit) as Record<string, any>[];
    const trades: PracticeTrade[] = rows.map(r => ({ id: r.id, instrumentId: r.instrument_id, symbol: r.symbol, date: r.trade_date, source: r.source, type: r.type, strike: r.strike,
      lots: r.lots, lotSize: r.lot_size, entryClick: r.entry_click, exitClick: r.exit_click, entryMinute: r.entry_minute, entryPrice: r.entry_price,
      exitMinute: r.exit_minute, exitPrice: r.exit_price, reason: r.reason, gross: r.gross, charges: r.charges, net: r.net, flags: JSON.parse(r.flags_json), note: r.note ?? undefined, createdAt: r.created_at }));
    const all = sqliteDb.prepare(`SELECT COUNT(*) trades, SUM(net > 0) wins, COALESCE(SUM(net),0) net, COALESCE(SUM(gross),0) gross, COALESCE(SUM(charges),0) charges,
      COUNT(DISTINCT instrument_id || trade_date) days, SUM(flags_json <> '[]') flagged FROM practice_trades`).get() as Record<string, number | null>;
    return { trades, summary: { trades: all.trades ?? 0, wins: all.wins ?? 0, net: all.net ?? 0, gross: all.gross ?? 0, charges: all.charges ?? 0, days: all.days ?? 0, flagged: all.flagged ?? 0 } };
  }

  remove(id: number): void { sqliteDb.prepare(`DELETE FROM practice_trades WHERE id=?`).run(id); }
}
