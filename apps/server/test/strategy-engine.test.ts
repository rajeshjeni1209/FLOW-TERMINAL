import { describe, expect, it } from 'vitest';
import type { Candle, LiveTick, OrderFlowSnapshot, RuleConfig, StrategyConfig } from '@flow/shared';
import { candleCloseTime, closedCandles, evaluateStrategy } from '../src/strategy/engine.js';
import { evaluateRule, type RuleContext } from '../src/strategy/rules.js';
import { validateStrategy } from '../src/strategy/schema.js';
import { loadTemplates } from '../src/strategy/templates.js';

const IST_0915 = Date.UTC(2026, 0, 12, 3, 45); // Monday 09:15 IST
const FIVE_MIN = 300_000;

/** 5m candles from 09:15 IST; prices in paise. */
function series(closes: number[], opts: { volume?: (i: number) => number; oi?: (i: number) => number; start?: number } = {}): Candle[] {
  return closes.map((close, i) => ({
    timestamp: (opts.start ?? IST_0915) + i * FIVE_MIN, open: close, high: close + 100, low: close - 100, close,
    volume: opts.volume?.(i) ?? 1000, openInterest: opts.oi?.(i)
  }));
}
const rising = (n: number, step = 200) => Array.from({ length: n }, (_, i) => 100_000 + i * step);
const falling = (n: number, step = 200) => Array.from({ length: n }, (_, i) => 200_000 - i * step);

const ctx = (candles: Candle[], extra: Partial<RuleContext> = {}): RuleContext => ({ candles, timeframe: '5m', mode: 'HISTORICAL', aux: new Map(), orderFlow: null, ...extra });
const rule = (r: Partial<RuleConfig> & Pick<RuleConfig, 'type'>) => ({ weight: 1, required: false, ...r }) as RuleConfig;

const snapshot = (bid: number, ask: number, stale = false): OrderFlowSnapshot => ({
  instrumentId: 1, receivedAt: 0, stale, bidQty: bid, askQty: ask, bidAskImbalance: bid + ask ? (bid - ask) / (bid + ask) : null,
  topBidQty: 0, topAskQty: 0, totalVolumeToday: 0, lastTradeQty: 0, estimatedCvd: 0, cvdLabel: 'ESTIMATED', footprintAvailable: false
});

// ─────────────────────────── Rules ───────────────────────────

describe('rule PRICE_VS_VWAP', () => {
  it('passes above VWAP and fails below, honouring the buffer', () => {
    expect(evaluateRule(rule({ type: 'PRICE_VS_VWAP', condition: 'ABOVE', bufferPercent: 0, lookback: 20 }), ctx(series(rising(10)))).status).toBe('PASS');
    expect(evaluateRule(rule({ type: 'PRICE_VS_VWAP', condition: 'ABOVE', bufferPercent: 0, lookback: 20 }), ctx(series(falling(10)))).status).toBe('FAIL');
    expect(evaluateRule(rule({ type: 'PRICE_VS_VWAP', condition: 'BELOW', bufferPercent: 0, lookback: 20 }), ctx(series(falling(10)))).status).toBe('PASS');
    expect(evaluateRule(rule({ type: 'PRICE_VS_VWAP', condition: 'ABOVE', bufferPercent: 5, lookback: 20 }), ctx(series(rising(10)))).status).toBe('FAIL');
  });
  it('reports NO_DATA when the session has no volume', () => {
    const r = evaluateRule(rule({ type: 'PRICE_VS_VWAP', condition: 'ABOVE', bufferPercent: 0, lookback: 20 }), ctx(series(rising(3), { volume: () => 0 })));
    expect(r.status).toBe('NO_DATA');
  });
  it('uses a rolling VWAP on daily candles and needs `lookback` candles', () => {
    const r = evaluateRule(rule({ type: 'PRICE_VS_VWAP', condition: 'ABOVE', bufferPercent: 0, lookback: 20 }), ctx(series(rising(5)), { timeframe: '1d' }));
    expect(r.status).toBe('NO_DATA');
    expect(evaluateRule(rule({ type: 'PRICE_VS_VWAP', condition: 'ABOVE', bufferPercent: 0, lookback: 5 }), ctx(series(rising(5)), { timeframe: '1d' })).status).toBe('PASS');
  });
});

describe('rule EMA_RELATION', () => {
  const ema = (relation: string) => rule({ type: 'EMA_RELATION', relation: relation as never, fast: 9, slow: 20, long: 50 });
  it('STACK_UP / STACK_DOWN', () => {
    expect(evaluateRule(ema('STACK_UP'), ctx(series(rising(60)))).status).toBe('PASS');
    expect(evaluateRule(ema('STACK_UP'), ctx(series(falling(60)))).status).toBe('FAIL');
    expect(evaluateRule(ema('STACK_DOWN'), ctx(series(falling(60)))).status).toBe('PASS');
  });
  it('needs `long` candles for a stack', () => {
    const r = evaluateRule(ema('STACK_UP'), ctx(series(rising(49))));
    expect(r.status).toBe('NO_DATA');
    expect(r.reason).toContain('Need 50');
  });
  it('FAST_ABOVE_SLOW / FAST_BELOW_SLOW', () => {
    expect(evaluateRule(ema('FAST_ABOVE_SLOW'), ctx(series(rising(25)))).status).toBe('PASS');
    expect(evaluateRule(ema('FAST_BELOW_SLOW'), ctx(series(rising(25)))).status).toBe('FAIL');
  });
  it('CROSS_ABOVE passes only on the candle where the cross happens', () => {
    const closes = [...falling(30), 260_000];
    expect(evaluateRule(ema('CROSS_ABOVE'), ctx(series(closes))).status).toBe('PASS');
    expect(evaluateRule(ema('CROSS_ABOVE'), ctx(series(closes.slice(0, -1)))).status).toBe('FAIL');
    expect(evaluateRule(ema('CROSS_BELOW'), ctx(series(closes))).status).toBe('FAIL');
  });
});

describe('rule BREAKOUT', () => {
  it('UP passes when close exceeds the prior N highs (current candle excluded)', () => {
    expect(evaluateRule(rule({ type: 'BREAKOUT', direction: 'UP', lookback: 5 }), ctx(series(rising(10)))).status).toBe('PASS');
    expect(evaluateRule(rule({ type: 'BREAKOUT', direction: 'UP', lookback: 5 }), ctx(series(rising(10, 50)))).status).toBe('FAIL'); // +50 < prior high (+100 wick)
  });
  it('DOWN passes below the prior N lows', () => {
    expect(evaluateRule(rule({ type: 'BREAKOUT', direction: 'DOWN', lookback: 5 }), ctx(series(falling(10)))).status).toBe('PASS');
    expect(evaluateRule(rule({ type: 'BREAKOUT', direction: 'DOWN', lookback: 5 }), ctx(series(rising(10)))).status).toBe('FAIL');
  });
  it('NO_DATA without lookback + 1 candles', () => {
    expect(evaluateRule(rule({ type: 'BREAKOUT', direction: 'UP', lookback: 10 }), ctx(series(rising(10)))).status).toBe('NO_DATA');
  });
});

describe('rule VOLUME_EXPANSION', () => {
  const r = rule({ type: 'VOLUME_EXPANSION', lookback: 5, multiplier: 1.5 });
  it('compares the last volume with the average of the previous N', () => {
    const pass = evaluateRule(r, ctx(series(rising(6), { volume: i => (i === 5 ? 2000 : 1000) })));
    expect(pass.status).toBe('PASS');
    expect(pass.value).toBe(2);
    expect(evaluateRule(r, ctx(series(rising(6), { volume: i => (i === 5 ? 1400 : 1000) }))).status).toBe('FAIL');
  });
  it('NO_DATA when the average volume is zero', () => {
    expect(evaluateRule(r, ctx(series(rising(6), { volume: i => (i === 5 ? 100 : 0) }))).status).toBe('NO_DATA');
  });
});

describe('rule OI_CHANGE', () => {
  const inc = rule({ type: 'OI_CHANGE', condition: 'INCREASE', minPercent: 5, lookback: 2 });
  it('measures % change over lookback candles', () => {
    const pass = evaluateRule(inc, ctx(series(rising(5), { oi: i => 1000 + i * 100 })));
    expect(pass.status).toBe('PASS'); // 1200 → 1400 = +16.7%
    expect(pass.value).toBeCloseTo(16.667, 2);
    expect(evaluateRule(rule({ type: 'OI_CHANGE', condition: 'DECREASE', minPercent: 5, lookback: 2 }), ctx(series(rising(5), { oi: i => 1000 + i * 100 }))).status).toBe('FAIL');
  });
  it('treats OI of 0 / missing as NO_DATA (Sahi returns 0 for non-derivatives)', () => {
    expect(evaluateRule(inc, ctx(series(rising(5), { oi: () => 0 }))).status).toBe('NO_DATA');
    expect(evaluateRule(inc, ctx(series(rising(5)))).status).toBe('NO_DATA');
  });
  it('can read OI from another instrument', () => {
    const aux = new Map([[99, series(rising(5), { oi: i => 1000 + i * 100 })]]);
    expect(evaluateRule(rule({ type: 'OI_CHANGE', condition: 'INCREASE', minPercent: 5, lookback: 2, instrumentId: 99 }), ctx(series(rising(5)), { aux })).status).toBe('PASS');
  });
});

describe('rule BID_ASK_IMBALANCE', () => {
  const bid = rule({ type: 'BID_ASK_IMBALANCE', condition: 'BID_HEAVY', threshold: 0.2 });
  it('is NO_DATA in historical mode (no historical order book)', () => {
    expect(evaluateRule(bid, ctx(series(rising(3)), { orderFlow: snapshot(300, 100) })).status).toBe('NO_DATA');
  });
  it('uses the live snapshot', () => {
    expect(evaluateRule(bid, ctx(series(rising(3)), { mode: 'LIVE', orderFlow: snapshot(300, 100) })).status).toBe('PASS');
    expect(evaluateRule(bid, ctx(series(rising(3)), { mode: 'LIVE', orderFlow: snapshot(110, 100) })).status).toBe('FAIL');
    expect(evaluateRule(rule({ type: 'BID_ASK_IMBALANCE', condition: 'ASK_HEAVY', threshold: 0.2 }), ctx(series(rising(3)), { mode: 'LIVE', orderFlow: snapshot(100, 300) })).status).toBe('PASS');
  });
  it('is NO_DATA when the snapshot is missing or stale', () => {
    expect(evaluateRule(bid, ctx(series(rising(3)), { mode: 'LIVE' })).status).toBe('NO_DATA');
    expect(evaluateRule(bid, ctx(series(rising(3)), { mode: 'LIVE', orderFlow: snapshot(300, 100, true) })).status).toBe('NO_DATA');
  });
});

// ─────────────────────────── Engine ───────────────────────────

const baseConfig = (over: Partial<StrategyConfig> = {}): StrategyConfig => ({
  schemaVersion: 1, name: 'test', instrument: { underlyingId: 1, trade: { segment: 'EQUITY' } }, timeframe: '5m', direction: 'BULLISH',
  entry: { logic: 'ALL', minScore: 100, rules: [
    rule({ type: 'PRICE_VS_VWAP', condition: 'ABOVE', bufferPercent: 0, lookback: 20 }),
    rule({ type: 'EMA_RELATION', relation: 'STACK_UP', fast: 9, slow: 20, long: 50 }),
    rule({ type: 'BREAKOUT', direction: 'UP', lookback: 20 })
  ] },
  exit: { rules: [] },
  stopLoss: { type: 'PERCENT', value: 1 }, target: { type: 'R_MULTIPLE', value: 2 },
  maxTradesPerDay: 2, timeWindow: { start: '09:30', end: '15:00', squareOff: '15:15' }, risk: { mode: 'AMOUNT', value: 1000 },
  ...over
});
const candles60 = series(rising(60)); // last candle opens 14:10, closes 14:15 IST
const afterLast = candles60.at(-1)!.timestamp + FIVE_MIN + 10_000;
const freshTick = (now: number): LiveTick => ({ instrumentId: 1, exchangeSegment: 1, instrumentType: 2, lastTradePricePaise: 111_800, lastTradeTime: now - 1000, receivedAt: now - 900, stale: false });

describe('engine: closed candles only (no look-ahead)', () => {
  it('ignores a candle that has not closed at `now`', () => {
    const lastOpen = candles60.at(-1)!.timestamp;
    const e = evaluateStrategy(baseConfig(), { candles: candles60, now: lastOpen + FIVE_MIN - 1, mode: 'HISTORICAL' });
    expect(e.candleTime).toBe(candles60.at(-2)!.timestamp);
    expect(closedCandles(candles60, '5m', lastOpen + FIVE_MIN)).toHaveLength(60);
  });
  it('a daily candle closes at 15:30 IST', () => {
    expect(candleCloseTime({ timestamp: IST_0915, open: 0, high: 0, low: 0, close: 0, volume: 0 }, '1d')).toBe(Date.UTC(2026, 0, 12, 10, 0));
  });
});

describe('engine: signal gating', () => {
  it('signals in HISTORICAL mode when all rules pass inside the window', () => {
    const e = evaluateStrategy(baseConfig(), { candles: candles60, now: afterLast, mode: 'HISTORICAL' });
    expect(e.signal).toBe('BULLISH');
    expect(e.score).toBe(100);
    expect(e.freshness.status).toBe('FRESH');
    expect(e.rules.map(r => r.status)).toEqual(['PASS', 'PASS', 'PASS']);
    expect(e.invalidation).toContain('stop');
  });
  it('LIVE: no tick → STALE → NEUTRAL; fresh tick in session → signal', () => {
    const stale = evaluateStrategy(baseConfig(), { candles: candles60, now: afterLast, mode: 'LIVE' });
    expect(stale.signal).toBe('NEUTRAL');
    expect(stale.freshness.status).toBe('STALE');
    const live = evaluateStrategy(baseConfig(), { candles: candles60, now: afterLast, mode: 'LIVE', tick: freshTick(afterLast) });
    expect(live.signal).toBe('BULLISH');
  });
  it('LIVE: lagging candles are stale even with a fresh tick', () => {
    const now = afterLast + 20 * 60_000;
    const e = evaluateStrategy(baseConfig(), { candles: candles60, now, mode: 'LIVE', tick: freshTick(now) });
    expect(e.signal).toBe('NEUTRAL');
    expect(e.freshness.reasons.join()).toContain('Last closed candle ended');
  });
  it('LIVE: outside market hours is always stale', () => {
    const night = Date.UTC(2026, 0, 12, 19, 57);
    const e = evaluateStrategy(baseConfig(), { candles: candles60, now: night, mode: 'LIVE', tick: freshTick(night) });
    expect(e.freshness.reasons.join()).toContain('Market closed');
    expect(e.signal).toBe('NEUTRAL');
  });
  it('incomplete warm-up → INCOMPLETE → NEUTRAL', () => {
    const short = series(rising(30));
    const e = evaluateStrategy(baseConfig(), { candles: short, now: short.at(-1)!.timestamp + FIVE_MIN, mode: 'HISTORICAL' });
    expect(e.freshness.status).toBe('INCOMPLETE');
    expect(e.signal).toBe('NEUTRAL');
    expect(e.freshness.candlesRequired).toBe(50);
  });
  it('outside the entry window → NEUTRAL with reason', () => {
    const e = evaluateStrategy(baseConfig({ timeWindow: { start: '09:30', end: '14:00', squareOff: '15:15' } }), { candles: candles60, now: afterLast, mode: 'HISTORICAL' });
    expect(e.signal).toBe('NEUTRAL');
    expect(e.blockedBy.join()).toContain('Outside entry window');
  });
  it('max trades per day blocks new signals', () => {
    const e = evaluateStrategy(baseConfig(), { candles: candles60, now: afterLast, mode: 'HISTORICAL', tradesToday: 2 });
    expect(e.signal).toBe('NEUTRAL');
    expect(e.blockedBy.join()).toContain('Max trades per day');
  });
  it('NO_DATA on any entry rule blocks the signal (never signal on incomplete data)', () => {
    const cfg = baseConfig({ entry: { logic: 'SCORE', minScore: 50, rules: [...baseConfig().entry.rules, rule({ type: 'BID_ASK_IMBALANCE', condition: 'BID_HEAVY', threshold: 0.2 })] } });
    const e = evaluateStrategy(cfg, { candles: candles60, now: afterLast, mode: 'HISTORICAL' });
    expect(e.score).toBe(75);
    expect(e.signal).toBe('NEUTRAL');
    expect(e.blockedBy.join()).toContain('Incomplete data');
  });
});

describe('engine: scoring', () => {
  const failing = rule({ type: 'BREAKOUT', direction: 'DOWN', lookback: 5 });
  it('weights the score and honours minScore', () => {
    const rules = [rule({ type: 'PRICE_VS_VWAP', condition: 'ABOVE', bufferPercent: 0, lookback: 20, weight: 3 }), { ...failing, weight: 1 } as RuleConfig];
    const e = evaluateStrategy(baseConfig({ entry: { logic: 'SCORE', minScore: 70, rules } }), { candles: candles60, now: afterLast, mode: 'HISTORICAL' });
    expect(e.score).toBe(75);
    expect(e.signal).toBe('BULLISH');
  });
  it('a required rule must pass even when the score is high enough', () => {
    const rules = [rule({ type: 'PRICE_VS_VWAP', condition: 'ABOVE', bufferPercent: 0, lookback: 20, weight: 9 }), { ...failing, required: true } as RuleConfig];
    const e = evaluateStrategy(baseConfig({ entry: { logic: 'SCORE', minScore: 50, rules } }), { candles: candles60, now: afterLast, mode: 'HISTORICAL' });
    expect(e.score).toBe(90);
    expect(e.signal).toBe('NEUTRAL');
    expect(e.invalidation).toContain('Entry not confirmed');
  });
  it('ALL logic fails on a single failing rule', () => {
    const e = evaluateStrategy(baseConfig({ entry: { logic: 'ALL', minScore: 100, rules: [...baseConfig().entry.rules, failing] } }), { candles: candles60, now: afterLast, mode: 'HISTORICAL' });
    expect(e.signal).toBe('NEUTRAL');
  });
});

describe('engine: levels and exits', () => {
  it('computes stop and R-multiple target for both directions (paise)', () => {
    const ref = candles60.at(-1)!.close; // 111800
    const bull = evaluateStrategy(baseConfig(), { candles: candles60, now: afterLast, mode: 'HISTORICAL' }).levels!;
    expect(bull).toEqual({ reference: ref, stopLoss: Math.round(ref * 0.99), target: Math.round(ref + 2 * ref * 0.01) });
    const bear = evaluateStrategy(baseConfig({ direction: 'BEARISH', stopLoss: { type: 'POINTS', value: 10 }, target: { type: 'POINTS', value: 25 } }), { candles: candles60, now: afterLast, mode: 'HISTORICAL' }).levels!;
    expect(bear).toEqual({ reference: ref, stopLoss: ref + 1000, target: ref - 2500 });
  });
  it('reports exit when any exit rule passes', () => {
    const e = evaluateStrategy(baseConfig({ exit: { rules: [rule({ type: 'PRICE_VS_VWAP', condition: 'ABOVE', bufferPercent: 0, lookback: 20 })] } }), { candles: candles60, now: afterLast, mode: 'HISTORICAL' });
    expect(e.exit.triggered).toBe(true);
  });
});

// ─────────────────────────── Schema ───────────────────────────

describe('strategy schema', () => {
  it('every bundled template is valid once an instrument is chosen', () => {
    const templates = loadTemplates();
    expect(templates.length).toBeGreaterThanOrEqual(4);
    for (const t of templates) {
      const result = validateStrategy({ ...t.config, instrument: { ...(t.config.instrument as object), underlyingId: 123 } });
      expect(result.ok, `${t.file}: ${result.ok ? '' : result.errors.join('; ')}`).toBe(true);
    }
  });
  it('fills rule defaults', () => {
    const r = validateStrategy({ ...baseConfig(), entry: { logic: 'ALL', rules: [{ type: 'VOLUME_EXPANSION' }] } });
    expect(r.ok && r.config.entry.rules[0]).toMatchObject({ lookback: 20, multiplier: 1.5, weight: 1, required: false });
  });
  it('rejects option buying in the wrong direction, bad windows, bad EMA periods and unknown rules', () => {
    const errors = (input: unknown) => { const r = validateStrategy(input); return r.ok ? [] : r.errors.join(' | '); };
    expect(errors({ ...baseConfig(), instrument: { underlyingId: 1, trade: { segment: 'OPTIONS', optionType: 'PE' } } })).toContain('requires CE');
    expect(errors({ ...baseConfig(), timeWindow: { start: '11:00', end: '10:00', squareOff: '15:15' } })).toContain('end must be after start');
    expect(errors({ ...baseConfig(), timeWindow: { start: '09:00', end: '10:00', squareOff: '15:15' } })).toContain('09:15');
    expect(errors({ ...baseConfig(), entry: { logic: 'ALL', rules: [{ type: 'EMA_RELATION', relation: 'STACK_UP', fast: 20, slow: 9, long: 50 }] } })).toContain('fast < slow < long');
    expect(errors({ ...baseConfig(), entry: { logic: 'ALL', rules: [{ type: 'RSI' }] } })).not.toHaveLength(0);
    expect(errors({ ...baseConfig(), instrument: { trade: { segment: 'EQUITY' } } })).toContain('underlyingId');
  });
});
