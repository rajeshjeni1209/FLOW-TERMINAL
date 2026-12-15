import { describe, expect, it } from 'vitest';
import type { BacktestSettings, Candle, RuleConfig, StrategyConfig } from '@flow/shared';
import { runBacktest } from '../src/backtest/engine.js';
import { CHARGE_PRESETS, orderCharges, roundTripCharges } from '../src/backtest/charges.js';
import { summarize } from '../src/backtest/metrics.js';

const DAY1 = Date.UTC(2026, 0, 12, 3, 45); // Mon 09:15 IST
const M5 = 300_000;
const k = (i: number, o: number, h: number, l: number, c: number, day = DAY1): Candle => ({ timestamp: day + i * M5, open: o, high: h, low: l, close: c, volume: 1000 });
const flat = (i: number, p = 100_000, day = DAY1) => k(i, p, p + 100, p - 100, p, day);

const config = (over: Partial<StrategyConfig> = {}): StrategyConfig => ({
  schemaVersion: 1, name: 'bt', instrument: { underlyingId: 1, trade: { segment: 'FUTURES' } }, timeframe: '5m', direction: 'BULLISH',
  entry: { logic: 'ALL', minScore: 100, rules: [{ type: 'BREAKOUT', direction: 'UP', lookback: 3, weight: 1, required: false } as RuleConfig] },
  exit: { rules: [] },
  stopLoss: { type: 'POINTS', value: 5 }, target: { type: 'POINTS', value: 10 },   // ₹5 / ₹10 = 500 / 1000 paise
  maxTradesPerDay: 1, timeWindow: { start: '09:15', end: '15:00', squareOff: '15:15' }, risk: { mode: 'AMOUNT', value: 1000 },
  ...over
});
const settings = (over: Partial<BacktestSettings> = {}): BacktestSettings => ({
  from: '2026-01-12', to: '2026-01-13', slippagePct: 0, charges: CHARGE_PRESETS.NONE, sizing: { mode: 'FIXED', quantity: 10 }, ...over
});

/** Candles 0–3 flat at ₹1000; candle 3 breaks out (close ₹1010 > prior high ₹1001) → signal at 09:35 close; entry = open of candle 4. */
const setup = (after: Candle[]) => [flat(0), flat(1), flat(2), k(3, 100_000, 101_000, 99_900, 101_000), ...after];

describe('backtest fills (no look-ahead)', () => {
  it('enters at the NEXT candle open and exits at the target', () => {
    const r = runBacktest(config(), setup([k(4, 101_200, 101_300, 101_100, 101_250), k(5, 101_250, 102_300, 101_200, 102_000)]), settings());
    expect(r.trades).toHaveLength(1);
    const t = r.trades[0];
    expect(t.entryTime).toBe(DAY1 + 4 * M5);
    expect(t.entryPrice).toBe(101_200);       // candle 4 open, not the signal candle's close (101_000)
    expect(t.stopLoss).toBe(100_700);
    expect(t.target).toBe(102_200);
    expect(t.exitReason).toBe('TARGET');
    expect(t.exitPrice).toBe(102_200);
    expect(t.grossPnl).toBe(100);             // ₹10 × 10 units
    expect(t.rMultiple).toBe(2);
  });

  it('assumes the STOP first when one candle touches both levels', () => {
    const r = runBacktest(config(), setup([k(4, 101_200, 101_300, 101_100, 101_250), k(5, 101_250, 102_300, 100_600, 101_000)]), settings());
    expect(r.trades[0].exitReason).toBe('STOP');
    expect(r.trades[0].exitPrice).toBe(100_700);
  });

  it('fills a gap through the stop at the open (worse than the stop)', () => {
    const r = runBacktest(config(), setup([k(4, 101_200, 101_300, 101_100, 101_250), k(5, 100_000, 100_100, 99_800, 100_000)]), settings());
    expect(r.trades[0].exitReason).toBe('STOP');
    expect(r.trades[0].exitPrice).toBe(100_000);
  });

  it('applies adverse slippage on entry and stop exits', () => {
    const r = runBacktest(config(), setup([k(4, 100_000, 100_100, 99_900, 100_000), k(5, 100_000, 100_000, 99_000, 99_500)]), settings({ slippagePct: 0.1 }));
    const t = r.trades[0];
    expect(t.entryPrice).toBe(100_100);           // buy +0.1%
    expect(t.exitPrice).toBe(Math.round(99_600 * 0.999)); // stop 99_600, sell −0.1%
  });

  it('exits on an exit rule at the following open', () => {
    const exit = [{ type: 'BREAKOUT', direction: 'DOWN', lookback: 1, weight: 1, required: false } as RuleConfig];
    const r = runBacktest(config({ exit: { rules: exit } }), setup([
      k(4, 101_200, 101_300, 101_100, 101_250), k(5, 101_250, 101_300, 100_900, 100_950), // close ₹1009.50 < prior low ₹1011 → exit signal; stays above stop ₹1007
      k(6, 100_800, 100_900, 100_750, 100_800)
    ]), settings());
    expect(r.trades[0].exitReason).toBe('EXIT_RULE');
    expect(r.trades[0].exitTime).toBe(DAY1 + 6 * M5);
    expect(r.trades[0].exitPrice).toBe(100_800);
  });

  it('squares off at the configured time', () => {
    const rest = Array.from({ length: 70 }, (_, j) => flat(4 + j, 101_200));         // through 15:25 IST
    const r = runBacktest(config(), setup(rest), settings());
    const t = r.trades[0];
    expect(t.exitReason).toBe('SQUARE_OFF');
    expect(t.exitTime).toBe(DAY1 + 72 * M5);                                       // candle 15:10–15:15 closes at 15:15
  });

  it('squares off at the session’s last candle when the day ends early, and END_OF_DATA at the very end', () => {
    const day2 = DAY1 + 86_400_000;
    const r = runBacktest(config(), setup([flat(4, 101_200), flat(5, 101_200), flat(0, 101_200, day2)]), settings());
    expect(r.trades[0].exitReason).toBe('SQUARE_OFF');
    expect(r.trades[0].exitTime).toBe(DAY1 + 6 * M5);
    const r2 = runBacktest(config(), setup([flat(4, 101_200)]), settings());
    expect(r2.trades[0].exitReason).toBe('END_OF_DATA');
  });

  it('a signal on the last candle before the session ends is skipped, not filled next day', () => {
    const day2 = DAY1 + 86_400_000;
    const r = runBacktest(config(), [...setup([]), flat(0, 101_500, day2)], settings());
    expect(r.trades).toHaveLength(0);
    expect(r.warnings.join()).toContain('no candle left in the same session');
  });

  it('never trades outside [from, to] and respects maxTradesPerDay', () => {
    expect(runBacktest(config(), setup([flat(4, 101_200)]), settings({ from: '2026-01-13', to: '2026-01-13' })).trades).toHaveLength(0);
    const staircase = Array.from({ length: 20 }, (_, j) => k(4 + j, 101_000 + j * 2000, 101_100 + j * 2000 + 1500, 101_000 + j * 2000 - 50, 101_000 + j * 2000 + 1500));
    const two = runBacktest(config({ maxTradesPerDay: 2, target: { type: 'POINTS', value: 5 } }), setup(staircase), settings());
    expect(two.trades.length).toBe(2);
  });

  it('BEARISH trades profit when price falls', () => {
    const cfg = config({ direction: 'BEARISH', entry: { logic: 'ALL', minScore: 100, rules: [{ type: 'BREAKOUT', direction: 'DOWN', lookback: 3, weight: 1, required: false } as RuleConfig] } });
    const r = runBacktest(cfg, [flat(0), flat(1), flat(2), k(3, 100_000, 100_100, 99_000, 99_000), k(4, 98_800, 98_900, 98_700, 98_750), k(5, 98_750, 98_800, 97_700, 98_000)], settings());
    const t = r.trades[0];
    expect(t.entryPrice).toBe(98_800);
    expect(t.stopLoss).toBe(99_300);
    expect(t.target).toBe(97_800);
    expect(t.exitReason).toBe('TARGET');
    expect(t.grossPnl).toBe(100);
  });

  it('is unaffected by candles after the decision (no look-ahead)', () => {
    const base = setup([k(4, 101_200, 101_300, 101_100, 101_250)]);
    const a = runBacktest(config(), [...base, k(5, 101_250, 102_300, 101_200, 102_000)], settings());
    const b = runBacktest(config(), [...base, k(5, 50_000, 300_000, 40_000, 60_000)], settings());
    expect(a.trades[0].entryTime).toBe(b.trades[0].entryTime);
    expect(a.trades[0].entryPrice).toBe(b.trades[0].entryPrice);
  });

  it('sizes by risk and rounds down to the lot size', () => {
    // risk ₹1000, stop ₹5/unit → 200 units → lots of 75 → 150
    const r = runBacktest(config(), setup([k(4, 101_200, 101_300, 101_100, 101_250), k(5, 101_250, 102_300, 101_200, 102_000)]), settings({ sizing: { mode: 'RISK', lotSize: 75 } }));
    expect(r.trades[0].quantity).toBe(150);
  });
});

describe('charges', () => {
  it('computes futures-style charges per order', () => {
    const c = CHARGE_PRESETS.FUTURES; // ₹1000 × 100 = ₹1,00,000 turnover
    const gstBase = 20 + 1.73 + 0.1;
    expect(orderCharges(c, 'BUY', 100_000, 100)).toBeCloseTo(20 + 1.73 + 0.1 + 2 + gstBase * 0.18, 6);
    expect(orderCharges(c, 'SELL', 100_000, 100)).toBeCloseTo(20 + 20 + 1.73 + 0.1 + gstBase * 0.18, 6);
    expect(roundTripCharges(c, 'BEARISH', 100_000, 100_000, 100)).toBeCloseTo(orderCharges(c, 'SELL', 100_000, 100) + orderCharges(c, 'BUY', 100_000, 100), 6);
    expect(orderCharges(CHARGE_PRESETS.NONE, 'SELL', 100_000, 100)).toBe(0);
  });
  it('net P&L deducts charges', () => {
    const r = runBacktest(config(), setup([k(4, 101_200, 101_300, 101_100, 101_250), k(5, 101_250, 102_300, 101_200, 102_000)]), settings({ charges: CHARGE_PRESETS.FUTURES }));
    const t = r.trades[0];
    expect(t.charges).toBeGreaterThan(40);
    expect(t.netPnl).toBeCloseTo(t.grossPnl - t.charges, 9);
  });
});

describe('metrics', () => {
  const trade = (netPnl: number, entryTime: number, exitTime = entryTime + 1) => ({ netPnl, grossPnl: netPnl, charges: 0, entryTime, exitTime, rMultiple: netPnl / 100 }) as never;
  it('computes win rate, profit factor, expectancy, averages, drawdown and streaks', () => {
    const s = summarize([trade(200, DAY1), trade(-100, DAY1 + 3_600_000), trade(-100, DAY1 + 86_400_000), trade(300, DAY1 + 2 * 86_400_000)]);
    expect(s.summary).toMatchObject({ trades: 4, wins: 2, losses: 2, winRate: 0.5, netPnl: 300, profitFactor: 2.5, avgWin: 250, avgLoss: -100, expectancy: 75, avgR: 0.75, maxDrawdown: -200, maxConsecutiveLosses: 2 });
    expect(s.byDay.map(b => b.key)).toEqual(['2026-01-12', '2026-01-13', '2026-01-14']);
    expect(s.byTimeOfDay.find(b => b.key === '09:15–10:00')?.trades).toBe(3);
    expect(s.byWeekday[0].key).toBe('1-Mon');
  });
});
