import { describe, expect, it } from 'vitest';
import type { Candle, OptionLegRef, RuleConfig, StrategyConfig } from '@flow/shared';
import { evaluateRule, type RuleContext } from '../src/strategy/rules.js';
import { evaluateStrategy } from '../src/strategy/engine.js';
import { OptionResolver, type OptionContract } from '../src/strategy/options.js';
import { validateStrategy } from '../src/strategy/schema.js';
import { runBacktest } from '../src/backtest/engine.js';
import { CHARGE_PRESETS } from '../src/backtest/charges.js';

const T0 = Date.UTC(2026, 0, 12, 3, 45); // Mon 09:15 IST
const M5 = 300_000;
const bar = (i: number, o: number, h: number, l: number, c: number, volume = 1000): Candle => ({ timestamp: T0 + i * M5, open: o, high: h, low: l, close: c, volume });
const rule = (r: Record<string, unknown>) => ({ weight: 1, required: false, ...r }) as RuleConfig;
const ceRef: OptionLegRef = { instrumentId: 900, symbol: 'IDX26JAN84000CE', optionType: 'CE', expiry: '2026-01-15', strike: 8_400_000 };
const peRef: OptionLegRef = { ...ceRef, instrumentId: 901, symbol: 'IDX26JAN84000PE', optionType: 'PE' };
const ctx = (candles: Candle[], option?: RuleContext['option']): RuleContext => ({ candles, timeframe: '5m', mode: 'HISTORICAL', aux: new Map(), orderFlow: null, option });

/** 10 falling index candles (lows 100_000 → 99_100), then `last`. */
const fallThen = (last: Candle) => [...Array.from({ length: 10 }, (_, i) => bar(i, 100_100 - i * 100, 100_200 - i * 100, 100_000 - i * 100, 100_050 - i * 100)), last];
const hammer = bar(10, 99_000, 99_060, 98_700, 99_050);           // lower wick 300 vs body 50, close at 97% of range, fresh low

describe('rule CANDLE_PATTERN', () => {
  const h = rule({ type: 'CANDLE_PATTERN', pattern: 'HAMMER', wickRatio: 2, closePosition: 0.66, minRangePct: 0.03, trendLookback: 10, source: 'SIGNAL' });
  it('detects a hammer at a fresh low', () => {
    const r = evaluateRule(h, ctx(fallThen(hammer)));
    expect(r.status).toBe('PASS');
    expect(r.value).toBe(6);
  });
  it('rejects a hammer shape that is not at a fresh low', () => {
    expect(evaluateRule(h, ctx(fallThen(bar(10, 99_500, 99_560, 99_200, 99_550)))).reason).toContain('not at a fresh low');
  });
  it('rejects a short wick or a close low in the range', () => {
    expect(evaluateRule(h, ctx(fallThen(bar(10, 99_000, 99_300, 98_900, 99_250)))).reason).toContain('wick <');
    expect(evaluateRule(h, ctx(fallThen(bar(10, 98_800, 99_400, 98_700, 98_790)))).status).toBe('FAIL');
  });
  it('rejects tiny candles via minRangePct', () => {
    expect(evaluateRule({ ...h, minRangePct: 1 } as RuleConfig, ctx(fallThen(hammer))).reason).toContain('too small');
  });
  it('detects a shooting star at a fresh high', () => {
    const rise = [...Array.from({ length: 10 }, (_, i) => bar(i, 100_000 + i * 100, 100_100 + i * 100, 99_900 + i * 100, 100_050 + i * 100)), bar(10, 101_100, 101_400, 101_040, 101_050)];
    expect(evaluateRule(rule({ type: 'CANDLE_PATTERN', pattern: 'SHOOTING_STAR', wickRatio: 2, closePosition: 0.66, minRangePct: 0.03, trendLookback: 10, source: 'SIGNAL' }), ctx(rise)).status).toBe('PASS');
  });
  it('is NO_DATA on source OPTION without an option leg', () => {
    expect(evaluateRule({ ...h, source: 'OPTION' } as RuleConfig, ctx(fallThen(hammer))).status).toBe('NO_DATA');
  });
});

describe('rule PREMIUM_DIVERGENCE', () => {
  const div = rule({ type: 'PREMIUM_DIVERGENCE', lookback: 10 });
  const premium = (lastLow: number) => [...Array.from({ length: 10 }, (_, i) => bar(i, 30_000, 30_500, 29_000 + i * 50, 30_100)), bar(10, 30_000, 30_600, lastLow, 30_400)];
  it('passes when the index makes a new low but the CE premium does not', () => {
    const r = evaluateRule(div, ctx(fallThen(hammer), { ref: ceRef, candles: premium(29_500) }));
    expect(r.status).toBe('PASS');
    expect(r.reason).toContain('Divergence');
  });
  it('fails when the premium also makes a new low', () => {
    expect(evaluateRule(div, ctx(fallThen(hammer), { ref: ceRef, candles: premium(28_000) })).reason).toContain('premium also made a new low');
  });
  it('fails when the index makes no new extreme', () => {
    expect(evaluateRule(div, ctx(fallThen(bar(10, 99_500, 99_560, 99_200, 99_550)), { ref: ceRef, candles: premium(29_500) })).reason).toContain('index made no new low');
  });
  it('is NO_DATA when the premium candle is not for the same window', () => {
    expect(evaluateRule(div, ctx(fallThen(hammer), { ref: ceRef, candles: premium(29_500).slice(0, -1) })).status).toBe('NO_DATA');
  });
  it('PE: index new high while the PE premium holds', () => {
    const rise = [...Array.from({ length: 10 }, (_, i) => bar(i, 100_000 + i * 100, 100_100 + i * 100, 99_900 + i * 100, 100_050 + i * 100)), bar(10, 101_100, 101_400, 101_040, 101_050)];
    expect(evaluateRule(div, ctx(rise, { ref: peRef, candles: premium(29_500) })).status).toBe('PASS');
  });
});

describe('rule VOLUME_BUILDUP', () => {
  const vb = rule({ type: 'VOLUME_BUILDUP', recent: 3, lookback: 5, multiplier: 1.5, source: 'OPTION' });
  const premiumVol = (base: number, recent: number) => Array.from({ length: 8 }, (_, i) => bar(i + 3, 30_000, 30_100, 29_900, 30_000, i < 5 ? base : recent));
  const idx = Array.from({ length: 11 }, (_, i) => bar(i, 100_000, 100_100, 99_900, 100_000));
  it('compares the recent average with the prior base on option volume', () => {
    const r = evaluateRule(vb, ctx(idx, { ref: ceRef, candles: premiumVol(100, 200) }));
    expect(r.status).toBe('PASS');
    expect(r.value).toBe(2);
    expect(evaluateRule(vb, ctx(idx, { ref: ceRef, candles: premiumVol(100, 120) })).status).toBe('FAIL');
  });
  it('is NO_DATA without base volume', () => {
    expect(evaluateRule(vb, ctx(idx, { ref: ceRef, candles: premiumVol(0, 200) })).status).toBe('NO_DATA');
  });
});

describe('OptionResolver', () => {
  const universe: OptionContract[] = [];
  let id = 1;
  for (const expiry of ['2026-01-15', '2026-01-22']) for (const strike of [8_380_000, 8_390_000, 8_400_000, 8_410_000, 8_420_000]) for (const optionType of ['CE', 'PE'] as const)
    universe.push({ id: id++, symbol: `${expiry}-${strike}-${optionType}`, optionType, expiry, strike, lotSize: 20 });
  const r = new OptionResolver(universe);
  const mon = Date.UTC(2026, 0, 12, 5, 0);                  // Mon 12 Jan 10:30 IST
  const expiryDay1500 = Date.UTC(2026, 0, 15, 9, 30);        // Thu 15 Jan 15:00 IST
  const expiryDay1545 = Date.UTC(2026, 0, 15, 10, 15);       // Thu 15 Jan 15:45 IST
  it('picks the nearest expiry, rolling after 15:30 on expiry day', () => {
    expect(r.nearestExpiry(mon)).toBe('2026-01-15');
    expect(r.nearestExpiry(expiryDay1500)).toBe('2026-01-15');
    expect(r.nearestExpiry(expiryDay1545)).toBe('2026-01-22');
    expect(r.nearestExpiry(Date.UTC(2026, 1, 1))).toBeNull();
  });
  it('knows from when "nearest expiry" is trustworthy', () => {
    expect(r.coverageFrom('2026-01-12')).toEqual({ from: '2026-01-09', estimated: true });   // previous expiry ≈ 15 − 7 = 8 Jan
    expect(r.coverageFrom('2026-01-20')).toEqual({ from: '2026-01-16', estimated: false });  // day after the known expired 15 Jan
  });
  it('picks ATM by spot and moves ITM/OTM in the right direction for CE and PE', () => {
    expect(r.resolve(mon, 8_401_200, 'CE')?.strike).toBe(8_400_000);
    expect(r.resolve(mon, 8_401_200, 'CE', 'ITM', 1)?.strike).toBe(8_390_000);
    expect(r.resolve(mon, 8_401_200, 'CE', 'OTM', 2)?.strike).toBe(8_420_000);
    expect(r.resolve(mon, 8_401_200, 'PE', 'ITM', 1)?.strike).toBe(8_410_000);
    expect(r.resolve(mon, 8_401_200, 'PE', 'OTM', 1)?.optionType).toBe('PE');
    expect(r.resolve(mon, 8_401_200, 'CE', 'OTM', 9)).toBeNull();
  });
});

// ─────────────── Engine + backtest on the premium ───────────────
const optConfig = (over: Partial<StrategyConfig> = {}): StrategyConfig => ({
  schemaVersion: 1, name: 'opt', instrument: { underlyingId: 1, trade: { segment: 'OPTIONS', optionType: 'CE', strike: 'ATM' } }, timeframe: '5m', direction: 'BULLISH',
  entry: { logic: 'ALL', minScore: 100, rules: [rule({ type: 'BREAKOUT', direction: 'UP', lookback: 3 })] }, exit: { rules: [] },
  stopLoss: { type: 'PERCENT', value: 10 }, target: { type: 'R_MULTIPLE', value: 2 }, maxTradesPerDay: 1,
  timeWindow: { start: '09:15', end: '15:00', squareOff: '15:15' }, risk: { mode: 'AMOUNT', value: 1000 }, ...over
});
const flat = (i: number, p = 100_000) => bar(i, p, p + 100, p - 100, p);
const index = [flat(0), flat(1), flat(2), bar(3, 100_000, 101_000, 99_900, 101_000), flat(4, 101_200), flat(5, 101_200), flat(6, 101_200)];
const prem = [bar(0, 20_000, 20_100, 19_900, 20_000), bar(1, 20_000, 20_100, 19_900, 20_000), bar(2, 20_000, 20_100, 19_900, 20_000),
  bar(3, 20_000, 21_000, 19_900, 21_000), bar(4, 21_000, 21_500, 20_800, 21_400), bar(5, 21_400, 25_500, 21_300, 25_000), bar(6, 25_000, 25_100, 24_900, 25_000)];

describe('premium levels and premium backtest', () => {
  it('computes stop/target on the premium when an option leg is present', () => {
    const e = evaluateStrategy(optConfig(), { candles: index.slice(0, 4), now: T0 + 4 * M5, mode: 'HISTORICAL', option: { ref: ceRef, candles: prem.slice(0, 4) } });
    expect(e.levelsOn).toBe('OPTION');
    expect(e.option?.instrumentId).toBe(900);
    expect(e.levels).toEqual({ reference: 21_000, stopLoss: 18_900, target: 25_200 });
  });

  it('fills on the premium at the next open and books premium P&L (long premium, CE and PE alike)', () => {
    const settings = { from: '2026-01-12', to: '2026-01-12', slippagePct: 0, charges: CHARGE_PRESETS.NONE, sizing: { mode: 'FIXED' as const, quantity: 20 } };
    const source = (ref: OptionLegRef) => ({ resolve: () => ref, candlesOf: () => prem });
    for (const [cfg, ref] of [[optConfig(), ceRef], [optConfig({ direction: 'BEARISH', instrument: { underlyingId: 1, trade: { segment: 'OPTIONS', optionType: 'PE', strike: 'ATM' } } }), peRef]] as const) {
      const r = runBacktest(cfg, index, settings, { option: source(ref) });
      const t = r.trades[0];
      expect(t.instrumentId).toBe(ref.instrumentId);
      expect(t.entryPrice).toBe(21_000);           // premium candle 4 open
      expect(t.target).toBe(21_000 + 2 * 2_100);   // 10% stop on premium ref 21_000 → 2R target
      expect(t.exitReason).toBe('TARGET');
      expect(t.grossPnl).toBe((25_200 - 21_000) / 100 * 20);
      expect(r.warnings.join()).toContain('option PREMIUM');
    }
  });

  it('skips a signal when the premium has no candle at the entry time', () => {
    const settings = { from: '2026-01-12', to: '2026-01-12', slippagePct: 0, charges: CHARGE_PRESETS.NONE, sizing: { mode: 'FIXED' as const, quantity: 20 } };
    const gappy = prem.filter((_, i) => i !== 4);
    const r = runBacktest(optConfig(), index, settings, { option: { resolve: () => ceRef, candlesOf: () => gappy } });
    // Candle-3 signal can't fill (no premium at candle 4) → skipped; candle 4 breaks out again → fills at candle 5.
    expect(r.warnings.join()).toContain('1 signal(s) skipped: no premium candle at the entry time');
    expect(r.trades[0].entryTime).toBe(T0 + 5 * M5);
    expect(r.trades[0].entryPrice).toBe(21_400);
  });
});

describe('schema: option rules', () => {
  it('requires segment OPTIONS for premium rules', () => {
    const base = { ...optConfig(), instrument: { underlyingId: 1, trade: { segment: 'FUTURES' } }, entry: { logic: 'ALL', rules: [{ type: 'PREMIUM_DIVERGENCE' }] } };
    const r = validateStrategy(base);
    expect(r.ok).toBe(false);
    expect(r.ok ? '' : r.errors.join()).toContain('need segment OPTIONS');
  });
  it('fills defaults for the new rules', () => {
    const r = validateStrategy({ ...optConfig(), entry: { logic: 'ALL', rules: [{ type: 'CANDLE_PATTERN', pattern: 'HAMMER' }, { type: 'VOLUME_BUILDUP' }] } });
    expect(r.ok && r.config.entry.rules).toEqual([
      expect.objectContaining({ wickRatio: 2, closePosition: 0.66, minRangePct: 0.03, trendLookback: 10, source: 'SIGNAL' }),
      expect.objectContaining({ recent: 3, lookback: 20, multiplier: 1.5, source: 'OPTION' })
    ]);
  });
});
