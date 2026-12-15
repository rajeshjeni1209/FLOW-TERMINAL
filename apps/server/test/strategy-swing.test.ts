import { describe, expect, it } from 'vitest';
import type { Candle, OptionLegRef, RuleConfig } from '@flow/shared';
import { evaluateRule, type RuleContext } from '../src/strategy/rules.js';
import { aggregateMinutes } from '../src/infrastructure/candleAggregation.js';
import { validateStrategy } from '../src/strategy/schema.js';

const T0 = Date.UTC(2026, 0, 12, 3, 45); // Mon 09:15 IST
const M2 = 120_000;
const k = (i: number, o: number, h: number, l: number, c: number): Candle => ({ timestamp: T0 + i * M2, open: o, high: h, low: l, close: c, volume: 1000 });
const ctx = (candles: Candle[], option?: RuleContext['option']): RuleContext => ({ candles, timeframe: '2m', mode: 'HISTORICAL', aux: new Map(), orderFlow: null, option });
const swing = (over: Record<string, unknown> = {}) => ({
  type: 'SWING_REJECTION', pattern: 'HAMMER', swingLookback: 25, minSwingAge: 3, maxDistancePct: 0.5, wickRatio: 2, closePosition: 0.6, minRangePct: 0.02, confirmWithin: 3,
  weight: 1, required: false, ...over
}) as RuleConfig;

/**
 * Like the user's chart: a fall to a swing low (#20, low ₹980), a bounce, a pullback that prints a HIGHER-LOW hammer (#30, low ₹982),
 * one candle that does not yet clear the hammer high (#31), then the first close above it (#32).
 */
function chart(overrides: Record<number, Candle> = {}): Candle[] {
  const out: Candle[] = [];
  for (let i = 0; i <= 20; i++) { const p = 100_000 - i * 100; out.push(k(i, p + 50, p + 80, p - 20, p)); }   // fall to 98_000 close; low 97_980 at #20
  out[20] = k(20, 98_050, 98_080, 98_000, 98_030);                                                               // swing low 98_000
  for (let i = 21; i <= 29; i++) { const p = 98_000 + (i - 20) * 60; out.push(k(i, p - 20, p + 30, p - 40, p)); } // bounce to ~98_540
  out.push(k(30, 98_400, 98_440, 98_200, 98_420));                                                               // hammer: low 98_200 > 98_000 (0.20%)
  out.push(k(31, 98_380, 98_438, 98_370, 98_430));                                                               // plain candle (no long wick), no close above 98_440 yet
  out.push(k(32, 98_430, 98_520, 98_410, 98_500));                                                               // first close above → confirm
  for (const [i, c] of Object.entries(overrides)) out[Number(i)] = c;
  return out;
}
/** Price mirror (p → 200_000 − p, high ↔ low) turns the bullish chart into the bearish one. */
const mirror = (c: Candle): Candle => ({ ...c, open: 200_000 - c.open, close: 200_000 - c.close, high: 200_000 - c.low, low: 200_000 - c.high });

describe('rule SWING_REJECTION', () => {
  it('confirms a higher-low hammer on the first close above its high', () => {
    const r = evaluateRule(swing(), ctx(chart()));
    expect(r.status).toBe('PASS');
    expect(r.reason).toContain('2 candle(s) ago');
    expect(r.value).toBeCloseTo(0.204, 2);       // distance above the swing low, %
  });
  it('waits while the hammer high is not yet cleared', () => {
    const r = evaluateRule(swing(), ctx(chart().slice(0, 32)));
    expect(r.status).toBe('FAIL');
    expect(r.reason).toContain('Setup waiting for a close above');
  });
  it('fires only once: a second close above does not re-trigger', () => {
    const again = [...chart(), k(33, 98_500, 98_600, 98_480, 98_580)];
    expect(evaluateRule(swing(), ctx(again)).status).toBe('FAIL');
  });
  it('rejects a hammer that makes a new low (not a higher low)', () => {
    expect(evaluateRule(swing(), ctx(chart({ 30: k(30, 98_100, 98_440, 97_900, 98_420) })))).toMatchObject({ status: 'FAIL' });
  });
  it('rejects a higher low that is too far above the swing low', () => {
    expect(evaluateRule(swing({ maxDistancePct: 0.1 }), ctx(chart())).status).toBe('FAIL');
  });
  it('rejects the setup if price broke below the hammer low before confirming', () => {
    expect(evaluateRule(swing(), ctx(chart({ 31: k(31, 98_430, 98_438, 98_150, 98_160) }))).status).toBe('FAIL');
  });
  it('needs swingLookback + confirmWithin + 1 candles', () => {
    expect(evaluateRule(swing(), ctx(chart().slice(0, 20))).status).toBe('NO_DATA');
  });
  it('mirrors for a lower-high shooting star confirmed below its low', () => {
    expect(evaluateRule(swing({ pattern: 'SHOOTING_STAR' }), ctx(chart().map(mirror))).status).toBe('PASS');
    expect(evaluateRule(swing({ pattern: 'SHOOTING_STAR' }), ctx(chart())).status).toBe('FAIL');
  });
});

describe('PREMIUM_DIVERGENCE mode HOLDS', () => {
  const ref: OptionLegRef = { instrumentId: 9, symbol: 'X-CE', optionType: 'CE', expiry: '2026-01-15', strike: 9_840_000 };
  const holds = { type: 'PREMIUM_DIVERGENCE', mode: 'HOLDS', lookback: 10, recent: 3, weight: 1, required: false } as RuleConfig;
  const idx = chart();
  const premium = (recentLow: number) => idx.map((c, i) => k(i, 20_000, 20_500, i >= idx.length - 3 ? recentLow : 19_500, 20_200));
  it('passes when the last premium lows stay above the prior low', () => {
    expect(evaluateRule(holds, ctx(idx, { ref, candles: premium(19_800) })).status).toBe('PASS');
  });
  it('fails when the premium breaks its prior low', () => {
    expect(evaluateRule(holds, ctx(idx, { ref, candles: premium(19_400) })).status).toBe('FAIL');
  });
});

describe('2m candles from real 1m rows', () => {
  const m = (min: number, o: number, h: number, l: number, c: number, v: number) => [T0 + min * 60_000, o, h, l, c, v];
  it('pairs minutes aligned to 09:15 IST and combines OHLCV', () => {
    expect(aggregateMinutes([m(0, 10, 12, 9, 11, 5), m(1, 11, 15, 10, 14, 7), m(2, 14, 14, 13, 13, 1), m(3, 13, 16, 12, 16, 2)], 2))
      .toEqual([[T0, 10, 15, 9, 14, 12], [T0 + M2, 14, 16, 12, 16, 3]]);
  });
  it('drops an incomplete window unless it is the newest and partial candles were requested', () => {
    const rows = [m(0, 10, 12, 9, 11, 5), m(1, 11, 15, 10, 14, 7), m(2, 14, 14, 13, 13, 1)];
    expect(aggregateMinutes(rows, 2)).toHaveLength(1);
    expect(aggregateMinutes(rows, 2, true)).toEqual([[T0, 10, 15, 9, 14, 12], [T0 + M2, 14, 14, 13, 13, 1]]);
    expect(aggregateMinutes([m(1, 11, 15, 10, 14, 7), m(2, 14, 14, 13, 13, 1), m(3, 13, 16, 12, 16, 2)], 2)).toEqual([[T0 + M2, 14, 16, 12, 16, 3]]);
  });
  it('keeps the session’s last 1-minute window (15:29–15:30)', () => {
    expect(aggregateMinutes([m(374, 20, 21, 19, 20, 4)], 2)).toEqual([[T0 + 374 * 60_000, 20, 21, 19, 20, 4]]);
  });
});

describe('schema defaults', () => {
  it('fills SWING_REJECTION and HOLDS defaults and accepts 2m', () => {
    const r = validateStrategy({
      schemaVersion: 1, name: 's', instrument: { underlyingId: 1, trade: { segment: 'OPTIONS', optionType: 'CE' } }, timeframe: '2m', direction: 'BULLISH',
      entry: { logic: 'ALL', rules: [{ type: 'SWING_REJECTION', pattern: 'HAMMER' }, { type: 'PREMIUM_DIVERGENCE', mode: 'HOLDS' }] },
      stopLoss: { type: 'PERCENT', value: 20 }, target: { type: 'R_MULTIPLE', value: 2 }, maxTradesPerDay: 2,
      timeWindow: { start: '09:30', end: '14:30', squareOff: '15:15' }, risk: { mode: 'AMOUNT', value: 1000 }
    });
    expect(r.ok).toBe(true);
    expect(r.ok && r.config.entry.rules[0]).toMatchObject({ swingLookback: 60, minSwingAge: 3, maxDistancePct: 0.5, confirmWithin: 3 });
    expect(r.ok && r.config.entry.rules[1]).toMatchObject({ mode: 'HOLDS', recent: 1, lookback: 10 });
  });
});
