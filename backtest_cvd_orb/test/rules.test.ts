import { describe, expect, it } from 'vitest';
import { range, firstCloseOutside, walkExit, atmStrike, roundTripCharges, maxDrawdown, longestLosingStreak, profitFactor, bootstrapMeanCI,
  ORB60_SIGNAL_ROWS, ORB15_SIGNAL_ROWS, ROW, type Bars } from '../src/rules.js';
import { lotSize, weeklyExpiry, costRates } from '../src/config.js';

const bars = (pairs: [number, number][]): Bars => { const b: Bars = { close: [] }; for (const [m, c] of pairs) b.close[m] = c; return b; };

describe('timing', () => {
  it('ORB60 checks the 11:14, 12:14, 13:14 and 14:14 row closes', () => {
    expect(ORB60_SIGNAL_ROWS).toEqual([ROW(11, 14), ROW(12, 14), ROW(13, 14), ROW(14, 14)]);
  });
  it('ORB15 2-minute candles start 09:30 and the last closes by 14:45', () => {
    expect(ORB15_SIGNAL_ROWS[0]).toBe(ROW(9, 31));
    expect(ORB15_SIGNAL_ROWS.at(-1)).toBe(ROW(14, 43));
    expect(ORB15_SIGNAL_ROWS.every((r, i, a) => i === 0 || r - a[i - 1] === 2)).toBe(true);
  });
});

describe('range and signal', () => {
  it('close-based range uses closes; a missing row gives null', () => {
    const b = bars([[555, 100], [556, 105], [557, 98]]);
    expect(range(b, 555, 557, false)).toEqual({ hi: 105, lo: 98 });
    expect(range(b, 555, 558, false)).toBeNull();
  });
  it('first hourly close outside the range wins; closes inside are ignored', () => {
    const b = bars([[ROW(11, 14), 104], [ROW(12, 14), 97], [ROW(13, 14), 110]]);
    expect(firstCloseOutside(b, ORB60_SIGNAL_ROWS, 105, 98)).toEqual({ dir: 'SHORT', row: ROW(12, 14) });
    expect(firstCloseOutside(bars([[ROW(11, 14), 101]]), ORB60_SIGNAL_ROWS, 105, 98)).toBeNull();
  });
});

describe('exit walk', () => {
  it('close-based stop triggers on a close at/beyond the stop and keeps that (worse) close', () => {
    const b = bars([[700, 100], [701, 96], [702, 89]]);
    expect(walkExit(b, 'LONG', 700, 702, 90, null, false)).toMatchObject({ reason: 'STOP', row: 702, spotExit: 89 });
  });
  it('no stop -> TIME exit at the last row close', () => {
    const b = bars([[700, 100], [701, 101]]);
    expect(walkExit(b, 'SHORT', 700, 701, 110, null, false)).toMatchObject({ reason: 'TIME', row: 701, spotExit: 101 });
  });
  it('OHLC: stop and target in the same candle -> stop first', () => {
    const b: Bars = { open: [], high: [], low: [], close: [] };
    b.open![700] = 100; b.high![700] = 170; b.low![700] = 60; b.close[700] = 120;
    expect(walkExit(b, 'LONG', 700, 700, 69, 162, true)).toMatchObject({ reason: 'STOP', spotExit: 69 });
  });
  it('OHLC: a gap open through the stop fills at the open (worse)', () => {
    const b: Bars = { open: [], high: [], low: [], close: [] };
    b.open![700] = 60; b.high![700] = 65; b.low![700] = 55; b.close[700] = 62;
    expect(walkExit(b, 'LONG', 700, 700, 69, 162, true)).toMatchObject({ reason: 'STOP', spotExit: 60, gap: true });
  });
  it('OHLC: target touch fills at the target level', () => {
    const b: Bars = { open: [], high: [], low: [], close: [] };
    b.open![700] = 100; b.high![700] = 130; b.low![700] = 99; b.close[700] = 110;
    expect(walkExit(b, 'SHORT', 700, 700, 131, 99, true)).toMatchObject({ reason: 'TARGET', spotExit: 99 });
  });
});

describe('strikes and costs', () => {
  it('ATM = nearest 50', () => { expect(atmStrike(25324.9)).toBe(25300); expect(atmStrike(25325)).toBe(25350); });
  it('charges: STT on sell, stamp on buy, GST on brokerage+exchange+SEBI', () => {
    const c = roundTripCharges(100, 120, 75, { brokeragePerOrder: 20, sttSellPct: 0.1, txnPct: 0.03503, sebiPerCrore: 10, stampBuyPct: 0.003, gstPct: 18 });
    expect(c.stt).toBeCloseTo(9000 * 0.001, 6);
    expect(c.stamp).toBeCloseTo(7500 * 0.00003, 6);
    expect(c.txn).toBeCloseTo(16500 * 0.0003503, 6);
    expect(c.gst).toBeCloseTo((40 + c.txn + c.sebi) * 0.18, 6);
  });
});

describe('dated rules', () => {
  it('lot size follows the contract expiry (NSE circulars)', () => {
    expect(lotSize('2024-04-25')).toBe(50);
    expect(lotSize('2024-05-02')).toBe(25);
    expect(lotSize('2024-12-26')).toBe(25);
    expect(lotSize('2025-01-02')).toBe(75);
    expect(lotSize('2025-01-30')).toBe(25); // last monthly with the old lot
    expect(lotSize('2025-12-30')).toBe(75);
    expect(lotSize('2026-01-06')).toBe(65);
  });
  it('weekly expiry: Thursday, Tuesday from Sep 2025, previous trading day on a holiday', () => {
    const days = new Set(['2025-08-25', '2025-08-26', '2025-08-27', '2025-08-28', '2025-09-01', '2025-09-02', '2026-03-02', '2026-03-04']);
    expect(weeklyExpiry('2025-08-25', days)).toBe('2025-08-28');
    expect(weeklyExpiry('2025-09-01', days)).toBe('2025-09-02');
    expect(weeklyExpiry('2026-03-02', days)).toBe('2026-03-02'); // 2026-03-03 holiday -> Monday
  });
  it('STT and exchange charge change on their effective dates', () => {
    expect(costRates('2023-03-31').sttSellPct).toBe(0.05);
    expect(costRates('2023-04-01').sttSellPct).toBe(0.0625);
    expect(costRates('2024-10-01').sttSellPct).toBe(0.1);
    expect(costRates('2026-04-01').sttSellPct).toBe(0.15);
    expect(costRates('2024-09-30').txnPct).toBe(0.0505);
    expect(costRates('2026-03-02', 'alt').txnPct).toBe(0.03553);
  });
});

describe('statistics', () => {
  it('drawdown, streak, profit factor', () => {
    expect(maxDrawdown([10, -5, -10, 20])).toBe(-15);
    expect(longestLosingStreak([1, -1, -2, 3, -1])).toBe(2);
    expect(profitFactor([10, -5])).toBe(2);
  });
  it('bootstrap CI brackets the mean and is reproducible', () => {
    const x = Array.from({ length: 200 }, (_, i) => (i % 7) - 3);
    const ci = bootstrapMeanCI(x, 1000, 1);
    expect(ci[0]).toBeLessThan(ci[1]);
    expect(bootstrapMeanCI(x, 1000, 1)).toEqual(ci);
  });
});
