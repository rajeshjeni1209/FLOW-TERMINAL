import { describe, expect, it } from 'vitest';
import type { Candle, RuleConfig, StrategyConfig } from '@flow/shared';
import { rsi } from '../src/strategy/indicators.js';
import { candlesRequired, evaluateRule, type RuleContext } from '../src/strategy/rules.js';
import { validateStrategy } from '../src/strategy/schema.js';
import { runBacktest } from '../src/backtest/engine.js';
import { CHARGE_PRESETS } from '../src/backtest/charges.js';

// Synthetic candles test pure logic only (allowed by CLAUDE.md); they never feed the running app.
const DAY0 = Date.UTC(2026, 0, 12, 3, 45); // 09:15 IST
const DAY = 86_400_000;
const daily = (closes: number[]): Candle[] => closes.map((c, i) => ({ timestamp: DAY0 + i * DAY, open: c, high: c + 100, low: c - 100, close: c, volume: 1000 }));
const ctx = (candles: Candle[]): RuleContext => ({ candles, timeframe: '1d', mode: 'HISTORICAL', aux: new Map(), orderFlow: null });
const rule = (r: Partial<RuleConfig> & Pick<RuleConfig, 'type'>) => ({ weight: 1, required: false, ...r }) as RuleConfig;

describe('rsi (Wilder)', () => {
  it('matches a hand-computed series for period 2', () => {
    // changes +1 +1 −1 +2 → seed gain 1, loss 0 → 100; then gain .5 loss .5 → 50; then gain 1.25 loss .25 → 100 − 100/6
    const r = rsi([10, 11, 12, 11, 13], 2);
    expect(r.slice(0, 4)).toEqual([null, null, 100, 50]);
    expect(r[4]).toBeCloseTo(100 - 100 / 6, 10);
  });
  it('is 50 on a flat series and null during warm-up', () => {
    expect(rsi([5, 5, 5, 5], 2)).toEqual([null, null, 50, 50]);
    expect(rsi([5, 6], 2)).toEqual([null, null]);
  });
  it('is insensitive to where the window starts once 10 × period candles are available (live vs backtest windows agree)', () => {
    const values = Array.from({ length: 300 }, (_, i) => 1000 + Math.round(100 * Math.sin(i / 3) + 40 * Math.cos(i / 7)));
    const full = rsi(values, 2).at(-1)!;
    const need = candlesRequired(rule({ type: 'RSI', period: 2, condition: 'BELOW', value: 10 }), '1d');
    const windowed = rsi(values.slice(-need), 2).at(-1)!;
    expect(Math.abs(full - windowed)).toBeLessThan(0.01);
  });
});

describe('rule RSI', () => {
  const down = daily([...Array.from({ length: 25 }, (_, i) => 100_000 + i * 1000), 121_000, 119_000]); // two sharp down days after a rise
  it('passes BELOW after a sharp dip and fails ABOVE', () => {
    const r = evaluateRule(rule({ type: 'RSI', period: 2, condition: 'BELOW', value: 15 }), ctx(down));
    expect(r.status).toBe('PASS');
    expect(r.value).toBeCloseTo(12.5, 6); // gain 1000 → 500 → 250, loss 0 → 1500 → 1750 ⇒ RS 1/7
    expect(evaluateRule(rule({ type: 'RSI', period: 2, condition: 'ABOVE', value: 90 }), ctx(down)).status).toBe('FAIL');
  });
  it('passes ABOVE on a steady rise', () => {
    expect(evaluateRule(rule({ type: 'RSI', period: 2, condition: 'ABOVE', value: 90 }), ctx(daily(Array.from({ length: 30 }, (_, i) => 100_000 + i * 500)))).status).toBe('PASS');
  });
  it('is NO_DATA without 10 × period + 1 candles', () => {
    const r = evaluateRule(rule({ type: 'RSI', period: 2, condition: 'BELOW', value: 10 }), ctx(daily([1, 2, 3, 4, 5].map(x => x * 1000))));
    expect(r.status).toBe('NO_DATA');
  });
});

describe('rule PRICE_VS_MA', () => {
  const up = daily(Array.from({ length: 30 }, (_, i) => 100_000 + i * 1000));
  it('compares the close with an SMA or EMA', () => {
    expect(evaluateRule(rule({ type: 'PRICE_VS_MA', ma: 'SMA', period: 20, condition: 'ABOVE' }), ctx(up)).status).toBe('PASS');
    expect(evaluateRule(rule({ type: 'PRICE_VS_MA', ma: 'SMA', period: 20, condition: 'BELOW' }), ctx(up)).status).toBe('FAIL');
    expect(evaluateRule(rule({ type: 'PRICE_VS_MA', ma: 'EMA', period: 10, condition: 'ABOVE' }), ctx(up)).status).toBe('PASS');
    const r = evaluateRule(rule({ type: 'PRICE_VS_MA', ma: 'SMA', period: 5, condition: 'ABOVE' }), ctx(up));
    expect(r.threshold).toBe((125_000 + 126_000 + 127_000 + 128_000 + 129_000) / 5);
  });
  it('is NO_DATA with fewer candles than the period', () => {
    expect(evaluateRule(rule({ type: 'PRICE_VS_MA', ma: 'SMA', period: 50, condition: 'ABOVE' }), ctx(up)).status).toBe('NO_DATA');
  });
});

describe('schema', () => {
  const cfg = (rules: unknown[]) => ({
    schemaVersion: 1, name: 't', instrument: { underlyingId: 1, trade: { segment: 'FUTURES' } }, timeframe: '1d', direction: 'BULLISH',
    entry: { logic: 'ALL', rules }, stopLoss: { type: 'PERCENT', value: 5 }, target: { type: 'PERCENT', value: 50 },
    maxTradesPerDay: 1, timeWindow: { start: '09:15', end: '15:15', squareOff: '15:20' }, risk: { mode: 'AMOUNT', value: 1000 }
  });
  it('accepts RSI and PRICE_VS_MA with defaults and rejects out-of-range values', () => {
    const ok = validateStrategy(cfg([{ type: 'RSI', condition: 'BELOW', value: 10 }, { type: 'PRICE_VS_MA', period: 200, condition: 'ABOVE' }]));
    expect(ok.ok).toBe(true);
    if (ok.ok) { expect(ok.config.entry.rules[0]).toMatchObject({ period: 14 }); expect(ok.config.entry.rules[1]).toMatchObject({ ma: 'SMA' }); }
    expect(validateStrategy(cfg([{ type: 'RSI', period: 1, condition: 'BELOW', value: 10 }])).ok).toBe(false);
    expect(validateStrategy(cfg([{ type: 'RSI', period: 2, condition: 'BELOW', value: 100 }])).ok).toBe(false);
    expect(validateStrategy(cfg([{ type: 'PRICE_VS_MA', period: 0, condition: 'ABOVE' }])).ok).toBe(false);
  });
});

describe('RSI dip-buy through the backtester (daily, no look-ahead)', () => {
  const config: StrategyConfig = {
    schemaVersion: 1, name: 'rsi2', instrument: { underlyingId: 1, trade: { segment: 'FUTURES' } }, timeframe: '1d', direction: 'BULLISH',
    entry: { logic: 'ALL', minScore: 100, rules: [rule({ type: 'RSI', period: 2, condition: 'BELOW', value: 15 }), rule({ type: 'PRICE_VS_MA', ma: 'SMA', period: 20, condition: 'ABOVE' })] },
    exit: { rules: [rule({ type: 'PRICE_VS_MA', ma: 'SMA', period: 5, condition: 'ABOVE' })] },
    stopLoss: { type: 'PERCENT', value: 50 }, target: { type: 'PERCENT', value: 100 },
    maxTradesPerDay: 1, timeWindow: { start: '09:15', end: '15:15', squareOff: '15:20' }, risk: { mode: 'AMOUNT', value: 1000 }
  };
  it('enters at the next open after the dip and exits at the next open after the close is back above SMA 5', () => {
    const candles = daily([...Array.from({ length: 25 }, (_, i) => 100_000 + i * 1000), 121_000, 119_000]);
    // day 27: opens 119,500, closes 123,000 (> SMA5 = 122,000) → exit rule; day 28 opens 123,200 → exit fill
    candles.push({ timestamp: DAY0 + 27 * DAY, open: 119_500, high: 123_500, low: 119_000, close: 123_000, volume: 1000 });
    candles.push({ timestamp: DAY0 + 28 * DAY, open: 123_200, high: 123_400, low: 123_000, close: 123_300, volume: 1000 });
    const r = runBacktest(config, candles, { from: '2026-01-12', to: '2026-03-31', slippagePct: 0, charges: CHARGE_PRESETS.NONE, sizing: { mode: 'FIXED', quantity: 1 } });
    expect(r.trades).toHaveLength(1);
    const t = r.trades[0];
    expect(t.entryTime).toBe(DAY0 + 27 * DAY);
    expect(t.entryPrice).toBe(119_500);
    expect(t.exitReason).toBe('EXIT_RULE');
    expect(t.exitTime).toBe(DAY0 + 28 * DAY);
    expect(t.exitPrice).toBe(123_200);
  });
});
