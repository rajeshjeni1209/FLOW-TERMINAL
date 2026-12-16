import { istDayKey, isRegularSession, type LevelBar, type LevelsResponse } from '@flow/shared';
import type { SahiRestMarketDataProvider } from '../infrastructure/SahiRestMarketDataProvider.js';
import { optionUniverse, underlyingSymbol } from '../strategy/options.js';
import { dropFilledDays, levelSignals, openingRange, sessionLevels, sessionZones } from './levels.js';

const CACHE_MS = 30_000;
const DAY = 86_400_000, FIVE_MIN = 300_000;
const WINDOW = { start: '09:30', end: '11:00', maxPerDay: 2 };
const toBars = (rows: unknown[]): LevelBar[] => (rows as number[][]).filter(r => Array.isArray(r) && r.length >= 5)
  .map(r => ({ timestamp: Number(r[0]), open: Number(r[1]), high: Number(r[2]), low: Number(r[3]), close: Number(r[4]) }))
  .sort((a, b) => a.timestamp - b.timestamp);

/**
 * Support / resistance levels and level events for the chart, from Sahi candles (read-only, CLOSED candles only).
 * Works for any instrument; round numbers only when the instrument has listed options (step from the scrip master).
 */
export class LevelService {
  private cache = new Map<number, { at: number; value: LevelsResponse }>();
  private steps = new Map<number, number | null>();
  constructor(private rest: SahiRestMarketDataProvider) {}

  async forInstrument(instrumentId: number, now = Date.now()): Promise<LevelsResponse> {
    const hit = this.cache.get(instrumentId);
    if (hit && now - hit.at < CACHE_MS) return hit.value;
    const warnings: string[] = [];
    const intraday = toBars((await this.rest.getCandles(instrumentId, '5m', now - 7 * DAY, now, false, false)).candles)
      .filter(b => b.timestamp + FIVE_MIN <= now);
    const tradeDate = intraday.length ? istDayKey(intraday.at(-1)!.timestamp) : null;
    const today = tradeDate ? intraday.filter(b => istDayKey(b.timestamp) === tradeDate) : [];
    const daily = dropFilledDays(toBars((await this.rest.getCandles(instrumentId, '1d', now - 180 * DAY, now, false, false)).candles));
    const prev = tradeDate ? daily.filter(d => istDayKey(d.timestamp) < tradeDate).at(-1) : undefined;
    if (!tradeDate) warnings.push('No closed 5-minute candles in the last 7 days.');
    if (!prev) warnings.push('Previous session not found in the daily candles — no levels.');
    const roundStep = await this.roundStep(instrumentId);
    const opening = openingRange(today);
    if (tradeDate && !opening) warnings.push('Opening range forms at 09:30 (needs the 09:15, 09:20 and 09:25 candles).');
    const span = today.length ? { low: Math.min(...today.map(b => b.low)), high: Math.max(...today.map(b => b.high)) } : prev ? { low: prev.low, high: prev.high } : { low: 0, high: 0 };
    // Price-action zones from swings of earlier sessions (15-minute, last ~30 days) and daily swings (~6 months).
    let zones: LevelsResponse['levels'] = [];
    if (prev && tradeDate) {
      const r15 = await this.rest.getCandles(instrumentId, '15m', now - 30 * DAY, now, false, false);
      if (r15.hasMore) warnings.push('15-minute history was truncated by the provider; zones use the part returned.');
      zones = sessionZones(toBars(r15.candles), daily, tradeDate, prev.close, istDayKey);
      if (!zones.length) warnings.push('No swing support/resistance zone found in the earlier sessions.');
    }
    const levels = prev ? [...sessionLevels(prev, opening, roundStep, span), ...zones].sort((a, b) => a.price - b.price) : [];
    const signals = levels.length ? levelSignals(today, levels, WINDOW) : [];
    const lastClosed = today.length ? today.at(-1)!.timestamp + FIVE_MIN : null;
    const fresh = tradeDate === istDayKey(now) && isRegularSession(now) && lastClosed != null && now - lastClosed <= FIVE_MIN + 2 * 60_000;
    if (!fresh) warnings.push('Market closed or data not current: events are history, no new signal.');
    const value: LevelsResponse = { instrumentId, tradeDate, levels, signals, window: WINDOW, lastClosed, fresh, roundStep, asOf: now, warnings };
    this.cache.set(instrumentId, { at: now, value });
    return value;
  }

  /** 10 × the strike step of the nearest listed expiry (scrip master); null when the instrument has no options. */
  private async roundStep(instrumentId: number): Promise<number | null> {
    if (this.steps.has(instrumentId)) return this.steps.get(instrumentId)!;
    let step: number | null = null;
    try {
      const symbol = await underlyingSymbol(instrumentId, this.rest);
      if (symbol) {
        const today = istDayKey(Date.now());
        const universe = optionUniverse(symbol).filter(c => c.expiry >= today);
        const nearest = universe.map(c => c.expiry).sort()[0];
        const strikes = [...new Set(universe.filter(c => c.expiry === nearest).map(c => c.strike))].sort((a, b) => a - b);
        const diffs = strikes.slice(1).map((k, i) => k - strikes[i]).filter(d => d > 0);
        if (diffs.length) step = Math.min(...diffs) * 10;
      }
    } catch { step = null; }
    this.steps.set(instrumentId, step);
    return step;
  }
}
