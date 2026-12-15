import { describe, expect, it } from 'vitest';
import type { Candle, RuleConfig, StrategyConfig } from '@flow/shared';
import { evaluateRule, type RuleContext } from '../src/strategy/rules.js';
import { runPortfolioBacktest, to15m } from '../src/trading/portfolioBacktest.js';
import { DEFAULT_RISK_SETTINGS } from '../src/trading/settings.js';
import { evaluateGates } from '../src/trading/gates.js';
import { buildConfigs, PARAM_GRID } from '../src/trading/strategyV1.js';
import type { UniverseStock } from '../src/trading/universe.js';

const D1 = Date.UTC(2026, 0, 12, 3, 45); // Mon 09:15 IST
const D2 = Date.UTC(2026, 0, 13, 3, 45); // Tue 09:15 IST
const M5 = 300_000;
const k = (t: number, o: number, h: number, l: number, c: number, volume = 1000): Candle => ({ timestamp: t, open: o, high: h, low: l, close: c, volume });
const rule = (r: Record<string, unknown>) => ({ weight: 1, required: false, ...r }) as RuleConfig;
const ctx = (candles: Candle[], extra: Partial<RuleContext> = {}): RuleContext => ({ candles, timeframe: '5m', mode: 'HISTORICAL', aux: new Map(), orderFlow: null, ...extra });

// ───────────── Rules ─────────────

describe('rule HTF_TREND (closed 15m candles)', () => {
  const up = Array.from({ length: 60 }, (_, i) => k(D1 + i * 900_000, 100_000 + i * 50, 100_100 + i * 50, 99_950 + i * 50, 100_040 + i * 50));
  it('passes in an up-trend, fails against it, NO_DATA without enough history', () => {
    const r = rule({ type: 'HTF_TREND', direction: 'UP', fast: 20, slow: 50 });
    expect(evaluateRule(r, ctx([k(D1, 1, 1, 1, 1)], { htf: up })).status).toBe('PASS');
    expect(evaluateRule({ ...r, direction: 'DOWN' } as RuleConfig, ctx([k(D1, 1, 1, 1, 1)], { htf: up })).status).toBe('FAIL');
    expect(evaluateRule(r, ctx([k(D1, 1, 1, 1, 1)], { htf: up.slice(0, 10) })).status).toBe('NO_DATA');
  });
});

describe('rule ORDER_BLOCK', () => {
  const r = rule({ type: 'ORDER_BLOCK', side: 'BULLISH', lookback: 60, impulseAtr: 1.5, impulseCandles: 3, atrPeriod: 14 });
  // 20 quiet candles (range 100), a bearish OB candle (#20: 100_000→99_900, low 99_850), a 3-candle impulse to 100_800,
  // a drift that stays above the zone, then a return into the zone.
  const build = (touchBefore = false, last?: Candle) => {
    const c: Candle[] = Array.from({ length: 20 }, (_, i) => k(D1 + i * M5, 100_000, 100_050, 99_950, 100_000));
    c.push(k(D1 + 20 * M5, 100_000, 100_020, 99_850, 99_900));                                  // OB: bearish
    c.push(k(D1 + 21 * M5, 99_900, 100_300, 99_890, 100_280), k(D1 + 22 * M5, 100_280, 100_600, 100_250, 100_580), k(D1 + 23 * M5, 100_580, 100_800, 100_550, 100_750));
    for (let j = 24; j < 30; j++) c.push(k(D1 + j * M5, 100_700, 100_750, touchBefore && j === 26 ? 99_990 : 100_400, 100_600));
    c.push(last ?? k(D1 + 30 * M5, 100_300, 100_320, 99_950, 100_100));                           // returns into 99_850–100_020, closes above 99_850
    return c;
  };
  it('passes on the first return to a fresh zone and reports the zone low as the level', () => {
    const res = evaluateRule(r, ctx(build()));
    expect(res.status).toBe('PASS');
    expect(res.level).toBe(99_850);
  });
  it('fails when the zone was already touched (not fresh)', () => {
    expect(evaluateRule(r, ctx(build(true))).status).toBe('FAIL');
  });
  it('fails when the candle closes through the zone, or has not reached it yet', () => {
    expect(evaluateRule(r, ctx(build(false, k(D1 + 30 * M5, 100_300, 100_320, 99_700, 99_800)))).reason).toContain('broke through');
    expect(evaluateRule(r, ctx(build(false, k(D1 + 30 * M5, 100_600, 100_650, 100_400, 100_500)))).reason).toContain('not reached');
  });
});

describe('rule SWEEP_OR_BOS', () => {
  const base = Array.from({ length: 25 }, (_, i) => k(D1 + i * M5, 100_000, 100_100, 99_900, 100_000));
  const r = rule({ type: 'SWEEP_OR_BOS', side: 'BULLISH', swingLookback: 20, within: 3 });
  it('detects a sweep below the swing low that closes back inside', () => {
    expect(evaluateRule(r, ctx([...base, k(D1 + 25 * M5, 100_000, 100_050, 99_800, 99_950)])).reason).toContain('Sweep');
  });
  it('detects a break of structure (close above the swing high)', () => {
    expect(evaluateRule(r, ctx([...base, k(D1 + 25 * M5, 100_000, 100_300, 99_950, 100_250)])).reason).toContain('Break of structure');
  });
  it('fails when neither happened within the window', () => {
    expect(evaluateRule(r, ctx([...base, k(D1 + 25 * M5, 100_000, 100_050, 99_950, 100_000)])).status).toBe('FAIL');
  });
});

describe('rule BREADTH', () => {
  const r = rule({ type: 'BREADTH', side: 'BULLISH', minMarketPct: 55, minSectorPct: 50, minSectorMembers: 3 });
  const snap = (up: number, sectorUp: number, sectorTotal = 4) => ({ up, down: 50 - up, total: 50, sector: 'IT', sectorUp, sectorDown: sectorTotal - sectorUp, sectorTotal });
  it('passes when market and sector agree', () => expect(evaluateRule(r, ctx([k(D1, 1, 1, 1, 1)], { breadth: snap(30, 3) })).status).toBe('PASS'));
  it('fails when either disagrees', () => {
    expect(evaluateRule(r, ctx([k(D1, 1, 1, 1, 1)], { breadth: snap(25, 3) })).status).toBe('FAIL');
    expect(evaluateRule(r, ctx([k(D1, 1, 1, 1, 1)], { breadth: snap(30, 1) })).status).toBe('FAIL');
  });
  it('is NO_DATA when the sector is too small to measure', () => expect(evaluateRule(r, ctx([k(D1, 1, 1, 1, 1)], { breadth: snap(30, 2, 2) })).status).toBe('NO_DATA'));
});

describe('rule SPREAD', () => {
  const r = rule({ type: 'SPREAD', maxSpreadPct: 0.05 });
  const quote = (bid: number, ask: number) => ({ bestBuys: [{ price: bid, qty: 1, numOrders: 1 }], bestSells: [{ price: ask, qty: 1, numOrders: 1 }] }) as never;
  it('is reported as not checkable in a backtest', () => expect(evaluateRule(r, ctx([k(D1, 1, 1, 1, 1)])).reason).toContain('Not checkable in a backtest'));
  it('needs depth live and enforces the limit', () => {
    expect(evaluateRule(r, ctx([k(D1, 1, 1, 1, 1)], { mode: 'LIVE' })).status).toBe('NO_DATA');
    expect(evaluateRule(r, ctx([k(D1, 1, 1, 1, 1)], { mode: 'LIVE', quote: quote(100_000, 100_020) })).status).toBe('PASS');
    expect(evaluateRule(r, ctx([k(D1, 1, 1, 1, 1)], { mode: 'LIVE', quote: quote(100_000, 100_200) })).status).toBe('FAIL');
  });
});

// ───────────── Portfolio backtest ─────────────

const stock = (id: number, symbol: string): UniverseStock => ({ instrumentId: id, symbol, sector: 'X', lotSize: 1, tickSize: 5 });
/** Simple config: hammer (gives a structure level) + volume ≥ 1.5×; stop at the hammer low; 2R target. */
const simple = (): StrategyConfig => ({
  schemaVersion: 1, name: 'simple', instrument: { underlyingId: 1, trade: { segment: 'EQUITY' } }, timeframe: '5m', direction: 'BULLISH',
  entry: { logic: 'ALL', minScore: 100, rules: [
    rule({ type: 'CANDLE_PATTERN', pattern: 'HAMMER', wickRatio: 2, closePosition: 0.66, minRangePct: 0.03, trendLookback: 0, source: 'SIGNAL' }),
    rule({ type: 'VOLUME_EXPANSION', lookback: 20, multiplier: 1.5 })
  ] },
  exit: { rules: [] }, stopLoss: { type: 'STRUCTURE', value: 0 }, target: { type: 'R_MULTIPLE', value: 2.5 }, maxTradesPerDay: 3,
  timeWindow: { start: '09:30', end: '14:45', squareOff: '15:10' }, risk: { mode: 'AMOUNT', value: 100 }
});
/** Day 1: 75 quiet candles. Day 2: quiet, a hammer with 3× volume at 10:05 (index 10), then `after` candles. */
function series(after: Candle[], hammerVol = 3000, offset = 0): Candle[] {
  const quiet = (t: number) => k(t, 100_000 + offset, 100_010 + offset, 99_990 + offset, 100_000 + offset);
  const day1 = Array.from({ length: 75 }, (_, i) => quiet(D1 + i * M5));
  const pre = Array.from({ length: 10 }, (_, i) => quiet(D2 + i * M5));
  const hammer = k(D2 + 10 * M5, 100_000 + offset, 100_050 + offset, 99_000 + offset, 100_040 + offset, hammerVol);
  const rest = after.map((c, j) => ({ ...c, timestamp: D2 + (11 + j) * M5 }));
  const fill = Array.from({ length: 75 - 11 - rest.length }, (_, j) => quiet(D2 + (11 + rest.length + j) * M5));
  return [...day1, ...pre, hammer, ...rest, ...fill];
}
const S = { ...DEFAULT_RISK_SETTINGS, slippagePct: 0 };
const bt = (data: Map<number, Candle[]>, universe: UniverseStock[], settings = S) =>
  runPortfolioBacktest({ universe, data, configs: [simple()], settings, from: '2026-01-13', to: '2026-01-13' });

describe('portfolio backtest (no look-ahead, portfolio limits)', () => {
  it('enters at the next candle open with funds-capped size and counts a candle touching stop AND target as a loss', () => {
    const r = bt(new Map([[1, series([k(0, 100_040, 103_000, 98_900, 100_500)])]]), [stock(1, 'AAA')]);
    const t = r.trades[0];
    expect(t.entryTime).toBe(D2 + 11 * M5);
    expect(t.entryPrice).toBe(100_040);
    expect(t.stopLoss).toBe(99_000);
    expect(t.quantity).toBe(4);                // ₹5,000 cash ÷ ₹1,000.40
    expect(t.exitReason).toBe('STOP');
    expect(t.netPnl).toBeLessThan(0);
    expect(r.signals[0].outcome).toBe('TRADED');
    expect(r.signals[0].rules.length).toBe(2);
  });

  it('squares off at 15:10', () => {
    const r = bt(new Map([[1, series([k(0, 100_040, 100_100, 99_900, 100_050)])]]), [stock(1, 'AAA')]);
    expect(r.trades[0].exitReason).toBe('SQUARE_OFF');
    expect(r.trades[0].exitTime).toBe(D2 + 71 * M5); // candle 15:05–15:10 closes at 15:10
  });

  it('takes one signal at a time: a simultaneous weaker signal is logged as skipped', () => {
    const r = bt(new Map([[1, series([], 3000)], [2, series([], 2000)]]), [stock(1, 'AAA'), stock(2, 'BBB')]);
    expect(r.trades).toHaveLength(1);
    expect(r.trades[0].symbol).toBe('AAA');
    expect(r.signals.find(s => s.symbol === 'BBB')?.reason).toContain('higher relative volume');
  });

  it('skips and logs a trade the funds cannot cover (never raises risk)', () => {
    const r = bt(new Map([[1, series([])]]), [stock(1, 'AAA')], { ...S, capital: 500 });
    expect(r.trades).toHaveLength(0);
    expect(r.signals[0].outcome).toBe('SKIPPED');
    expect(r.signals[0].reason).toContain('cannot cover one lot');
    expect(r.signals[0].reason).toContain('risk is never raised');
  });

  it('builds 15m candles from complete 5m windows only', () => {
    const c5 = [0, 1, 2, 3].map(i => k(D1 + i * M5, 1, 2 + i, 0, 1 + i));
    expect(to15m(c5)).toEqual([{ timestamp: D1, open: 1, high: 4, low: 0, close: 3, volume: 3000 }]);
  });
});

describe('strategy v1 and LIVE gates', () => {
  it('builds valid long/short configs for every grid point with all 7 entry rules', () => {
    expect(PARAM_GRID).toHaveLength(8);
    for (const p of PARAM_GRID) {
      const [long, short] = buildConfigs(p, DEFAULT_RISK_SETTINGS);
      expect(long.entry.rules.map(r => r.type)).toEqual(['HTF_TREND', 'ORDER_BLOCK', 'SWEEP_OR_BOS', 'VOLUME_EXPANSION', 'BREADTH', 'SPREAD']);
      expect(short.direction).toBe('BEARISH');
      expect(long.timeWindow).toEqual({ start: '09:30', end: '14:45', squareOff: '15:10' });
    }
  });
  it('keeps LIVE locked unless every gate passes', () => {
    const summary = { trades: 120, wins: 50, losses: 70, winRate: 0.42, grossPnl: 0, charges: 0, netPnl: 900, profitFactor: 1.35, avgWin: 100, avgLoss: -60, expectancy: 7.5, avgR: 0.1, maxDrawdown: -400, maxConsecutiveLosses: 6 };
    expect(evaluateGates({ summary, maxDrawdownPct: 9 }, { tradingDays: 30, expectancy: 4 }).open).toBe(true);
    expect(evaluateGates({ summary, maxDrawdownPct: 9 }, { tradingDays: 29, expectancy: 4 }).open).toBe(false);
    expect(evaluateGates({ summary: { ...summary, trades: 99 }, maxDrawdownPct: 9 }, { tradingDays: 30, expectancy: 4 }).open).toBe(false);
    expect(evaluateGates({ summary: { ...summary, profitFactor: 1.29 }, maxDrawdownPct: 9 }, { tradingDays: 30, expectancy: 4 }).open).toBe(false);
    expect(evaluateGates({ summary, maxDrawdownPct: 15 }, { tradingDays: 30, expectancy: 4 }).open).toBe(false);
    expect(evaluateGates(null, null).open).toBe(false);
  });
});
