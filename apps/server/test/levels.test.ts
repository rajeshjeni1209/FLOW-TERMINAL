import { describe, expect, it } from 'vitest';
import type { LevelBar } from '@flow/shared';
import { dropFilledDays, levelSignals, nearestLevels, openingRange, sessionLevels } from '../src/analysis/levels.js';

// Synthetic candles test pure logic only (allowed by CLAUDE.md); they never feed the running app.
const T0915 = Date.UTC(2026, 0, 12, 3, 45); // 09:15 IST
const M5 = 300_000;
const bar = (i: number, o: number, h: number, l: number, c: number): LevelBar => ({ timestamp: T0915 + i * M5, open: o, high: h, low: l, close: c });

describe('levels', () => {
  it('drops holiday-filled daily candles (O=H=L=C = previous close)', () => {
    const d = [bar(0, 100, 110, 90, 105), bar(1, 105, 105, 105, 105), bar(2, 106, 112, 101, 108)];
    expect(dropFilledDays(d)).toEqual([d[0], d[2]]);
  });

  it('builds the opening range only from the three 09:15–09:25 candles', () => {
    expect(openingRange([bar(0, 100, 104, 99, 103), bar(1, 103, 106, 101, 105)])).toBeNull();
    expect(openingRange([bar(0, 100, 104, 99, 103), bar(1, 103, 106, 101, 105), bar(2, 105, 105, 98, 99), bar(3, 99, 120, 90, 110)])).toEqual({ high: 106, low: 98 });
  });

  it('computes PDH/PDL/PDC, floor pivots and round numbers, sorted and de-duplicated', () => {
    const lv = sessionLevels({ high: 2_510_000, low: 2_490_000, close: 2_500_000 }, { high: 2_505_000, low: 2_495_000 }, 50_000, { low: 2_495_000, high: 2_505_000 });
    const by = (k: string) => lv.filter(l => l.kind === k).map(l => l.price);
    // P = (H+L+C)/3 = 2,500,000 = PDC = a round number → one level, the first label (PDC) kept.
    expect(lv.filter(l => l.price === 2_500_000).map(l => l.kind)).toEqual(['PDC']);
    // R1 = 2P − L = 2,510,000 = PDH → merged into PDH; S1 = 2P − H = 2,490,000 = PDL → merged into PDL.
    expect(by('PDH')).toEqual([2_510_000]);
    expect(by('R1')).toEqual([]);
    expect(by('PDL')).toEqual([2_490_000]);
    expect(by('R2')).toEqual([2_520_000]);
    expect(by('S2')).toEqual([2_480_000]);
    expect(by('ORH')).toEqual([2_505_000]);
    expect(lv.map(l => l.price)).toEqual([...lv.map(l => l.price)].sort((a, b) => a - b));
    expect(by('ROUND').every(p => p % 50_000 === 0)).toBe(true);
    // PDC 2,500,000 = pivot 2,500,000 = round 2,500,000 → one level
    expect(lv.filter(l => l.price === 2_500_000)).toHaveLength(1);
  });

  it('no round numbers without a strike step', () => {
    expect(sessionLevels({ high: 110, low: 90, close: 100 }, null, null, { low: 95, high: 105 }).some(l => l.kind === 'ROUND')).toBe(false);
  });

  it('finds the nearest support and resistance', () => {
    const lv = sessionLevels({ high: 110, low: 90, close: 100 }, null, null, { low: 95, high: 105 });
    const n = nearestLevels(lv, 104);
    expect(n.support?.price).toBeLessThan(104);
    expect(n.resistance?.price).toBeGreaterThan(104);
  });
});

describe('level events', () => {
  const levels = sessionLevels({ high: 1_000, low: 900, close: 950 }, null, null, { low: 900, high: 1_000 }); // P 950, R1 1000, S1 900, R2 1050, S2 850

  it('flags a bullish breakout when the close crosses a level, at the candle close time', () => {
    const s = levelSignals([bar(3, 990, 995, 985, 992), bar(4, 992, 1_010, 991, 1_005)], levels);
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ side: 'BULLISH', type: 'BREAKOUT', level: 'PDH', levelPrice: 1_000, time: T0915 + 5 * M5, inWindow: true, seq: 1 });
  });

  it('flags a bearish rejection at resistance (wick through, bearish close below)', () => {
    const s = levelSignals([bar(3, 990, 995, 985, 992), bar(4, 998, 1_004, 990, 993)], levels);
    expect(s[0]).toMatchObject({ side: 'BEARISH', type: 'REJECTION', level: 'PDH' });
  });

  it('numbers in-window events and flags those beyond the daily maximum; outside the window is not counted', () => {
    const bars = [bar(0, 940, 945, 935, 940), bar(1, 940, 960, 939, 955), // 09:20 close 09:25 — outside window
      bar(3, 955, 958, 950, 952), bar(4, 952, 1_010, 951, 1_005), bar(5, 1_005, 1_006, 940, 945), bar(6, 945, 960, 944, 955)];
    const s = levelSignals(bars, levels, { start: '09:30', end: '11:00', maxPerDay: 2 });
    expect(s[0]).toMatchObject({ inWindow: false, seq: null, overLimit: false });
    const inWin = s.filter(x => x.inWindow);
    expect(inWin.map(x => x.seq)).toEqual(inWin.map((_, i) => i + 1));
    expect(inWin.filter(x => x.overLimit).every(x => (x.seq ?? 0) > 2)).toBe(true);
    expect(inWin.length).toBeGreaterThanOrEqual(3);
    expect(inWin[2].overLimit).toBe(true);
  });

  it('ignores opening-range levels before 09:30', () => {
    const lv = sessionLevels({ high: 2_000, low: 1_000, close: 1_500 }, { high: 1_520, low: 1_480 }, null, { low: 1_480, high: 1_520 });
    const early = levelSignals([bar(0, 1_500, 1_510, 1_495, 1_505), bar(1, 1_505, 1_530, 1_504, 1_525)], lv);
    expect(early.some(x => x.level === 'ORH')).toBe(false);
  });
});
