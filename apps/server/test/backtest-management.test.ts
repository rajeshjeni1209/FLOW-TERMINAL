import { describe, expect, it } from 'vitest';
import type { BacktestSettings, Candle, RuleConfig, StrategyConfig } from '@flow/shared';
import { runBacktest } from '../src/backtest/engine.js';
import { CHARGE_PRESETS } from '../src/backtest/charges.js';
import { evaluateStrategy } from '../src/strategy/engine.js';
import { validateStrategy } from '../src/strategy/schema.js';

const T0 = Date.UTC(2026, 0, 12, 3, 45); // Mon 09:15 IST
const M5 = 300_000;
const k = (i: number, o: number, h: number, l: number, c: number): Candle => ({ timestamp: T0 + i * M5, open: o, high: h, low: l, close: c, volume: 1000 });
const flat = (i: number, p = 100_000) => k(i, p, p + 100, p - 100, p);
const settings: BacktestSettings = { from: '2026-01-12', to: '2026-01-12', slippagePct: 0, charges: CHARGE_PRESETS.NONE, sizing: { mode: 'FIXED', quantity: 1 } };

/** Breakout of 3 candles; the CANDLE_PATTERN-free setup uses a hammer at candle 3 so a STRUCTURE level exists. */
const hammerRule = { type: 'CANDLE_PATTERN', pattern: 'HAMMER', wickRatio: 2, closePosition: 0.66, minRangePct: 0.03, trendLookback: 0, source: 'SIGNAL', weight: 1, required: false } as RuleConfig;
const cfg = (over: Partial<StrategyConfig> = {}): StrategyConfig => ({
  schemaVersion: 1, name: 'm', instrument: { underlyingId: 1, trade: { segment: 'FUTURES' } }, timeframe: '5m', direction: 'BULLISH',
  entry: { logic: 'ALL', minScore: 100, rules: [hammerRule] }, exit: { rules: [] },
  stopLoss: { type: 'POINTS', value: 10 }, target: { type: 'R_MULTIPLE', value: 4 }, maxTradesPerDay: 1,
  timeWindow: { start: '09:15', end: '15:00', squareOff: '15:15' }, risk: { mode: 'AMOUNT', value: 1000 }, ...over
});
// Candle 0: hammer (low 99_000, close 100_000). Entry at candle 1 open = 100_000.
const hammer = k(0, 99_900, 100_050, 99_000, 100_000);

describe('STRUCTURE stop', () => {
  it('puts the stop just beyond the hammer low (level from the passing rule)', () => {
    const e = evaluateStrategy(cfg({ stopLoss: { type: 'STRUCTURE', value: 0.01 } }), { candles: [hammer], now: T0 + M5, mode: 'HISTORICAL' });
    expect(e.signal).toBe('BULLISH');
    expect(e.levels?.stopLoss).toBe(Math.round(99_000 - 99_000 * 0.0001));   // 98_990
    expect(e.levels?.target).toBe(100_000 + 4 * (100_000 - 98_990));
  });
  it('blocks the signal when no rule provides a structure level', () => {
    const noLevel = cfg({ stopLoss: { type: 'STRUCTURE', value: 0 }, entry: { logic: 'ALL', minScore: 100, rules: [{ type: 'BREAKOUT', direction: 'UP', lookback: 1, weight: 1, required: false } as RuleConfig] } });
    const e = evaluateStrategy(noLevel, { candles: [flat(0), k(1, 100_000, 100_500, 99_900, 100_400)], now: T0 + 2 * M5, mode: 'HISTORICAL' });
    expect(e.signal).toBe('NEUTRAL');
    expect(e.blockedBy.join()).toContain('No structure level');
  });
  it('backtest keeps the absolute structure stop and sizes R from the actual fill', () => {
    const r = runBacktest(cfg({ stopLoss: { type: 'STRUCTURE', value: 0 } }), [hammer, k(1, 100_200, 100_300, 98_900, 99_000)], settings);
    const t = r.trades[0];
    expect(t.entryPrice).toBe(100_200);
    expect(t.stopLoss).toBe(99_000);                   // the hammer low, not "entry − distance"
    expect(t.target).toBe(100_200 + 4 * 1_200);
    expect(t.exitReason).toBe('STOP');
    expect(t.rMultiple).toBe(-1);
  });
});

describe('trade management', () => {
  // Entry 100_000 at candle 1 open, stop 99_000 (₹10 → risk 1_000 paise).
  const run = (path: Candle[], management: StrategyConfig['management']) => runBacktest(cfg({ management }), [hammer, ...path], settings).trades[0];

  it('moves the stop to breakeven after +1R and exits there (small loss avoided)', () => {
    const t = run([k(1, 100_000, 101_100, 99_950, 101_000), k(2, 101_000, 101_050, 99_900, 99_950)], { breakevenAtR: 1 });
    expect(t.exitReason).toBe('BREAKEVEN');
    expect(t.exitPrice).toBe(100_000);
    expect(t.grossPnl).toBe(0);
  });
  it('without management, a winner that reverses becomes a full 1R loss', () => {
    const t = run([k(1, 100_000, 101_100, 99_950, 101_000), k(2, 101_000, 101_050, 98_900, 99_000)], undefined);
    expect(t.exitReason).toBe('STOP');
    expect(t.rMultiple).toBe(-1);
  });
  it('trails behind the best price after +2R and books the locked-in profit', () => {
    // Best 103_000 (+3R) → trail 1R behind = 102_000; the next candle drops through it.
    const t = run([k(1, 100_000, 102_100, 99_950, 102_000), k(2, 102_000, 103_000, 101_900, 102_900), k(3, 102_900, 102_950, 101_500, 101_600)],
      { breakevenAtR: 1, trailAfterR: 2, trailR: 1 });
    expect(t.exitReason).toBe('TRAIL');
    expect(t.exitPrice).toBe(102_000);
    expect(t.rMultiple).toBe(2);
  });
  it('still takes the full target when price gets there first', () => {
    const t = run([k(1, 100_000, 104_100, 99_950, 104_000)], { breakevenAtR: 1, trailAfterR: 2, trailR: 1 });
    expect(t.exitReason).toBe('TARGET');
    expect(t.rMultiple).toBe(4);
  });
  it('applies a stop move only from the NEXT candle (no intra-candle look-ahead)', () => {
    // Candle 1 reaches +1.1R and also dips to 99_500 — the breakeven stop must not apply within candle 1.
    const t = run([k(1, 100_000, 101_100, 99_500, 100_900), k(2, 100_900, 101_000, 98_000, 98_500)], { breakevenAtR: 1 });
    expect(t.exitTime).toBe(T0 + 2 * M5);
    expect(t.exitReason).toBe('BREAKEVEN');
  });
});

describe('schema', () => {
  const base = cfg() as unknown as Record<string, unknown>;
  it('accepts STRUCTURE with a 0 buffer and validates management', () => {
    expect(validateStrategy({ ...base, stopLoss: { type: 'STRUCTURE', value: 0 } }).ok).toBe(true);
    expect(validateStrategy({ ...base, stopLoss: { type: 'PERCENT', value: 0 } }).ok).toBe(false);
    expect(validateStrategy({ ...base, management: { breakevenAtR: 1, trailAfterR: 2, trailR: 1 } }).ok).toBe(true);
    const r = validateStrategy({ ...base, management: { trailAfterR: 2 } });
    expect(r.ok ? '' : r.errors.join()).toContain('trailAfterR and trailR must be set together');
  });
});
