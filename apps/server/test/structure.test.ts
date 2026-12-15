import { describe, expect, it } from 'vitest';
import { atrWilder, breaks, orderBlocks, swings, zoneState, type Bar, type StructureOptions } from '../src/analysis/structure.js';

const MIN5 = 300_000;
const opts: StructureOptions = { pivotLeft: 3, pivotRight: 3, atrPeriod: 3, minMoveAtr: 1.5, maxObLookback: 20, intervalMs: MIN5 };

/** Builds bars from [open, high, low, close] tuples, 5 minutes apart. */
const bars = (rows: [number, number, number, number][]): Bar[] => rows.map(([open, high, low, close], i) => ({ timestamp: i * MIN5, open, high, low, close }));

// A swing high at index 3 (high 110), a pull-back with a down candle at index 7, then a rally closing above 110 at index 10.
const scenario = bars([
  [100, 102, 99, 101], [101, 104, 100, 103], [103, 106, 102, 105], [105, 110, 104, 106], // 0-3: swing high 110 at 3
  [106, 107, 103, 104], [104, 105, 101, 102], [102, 103, 99, 100],                       // 4-6: confirm swing (3 right candles)
  [100, 101, 96, 97],                                                                      // 7: last DOWN candle = bullish OB (96..101)
  [97, 103, 97, 102], [102, 108, 101, 107],                                                // 8-9: rally
  [107, 113, 106, 112],                                                                    // 10: CLOSES above 110 → BOS
  [112, 114, 109, 113], [113, 113, 100, 102],                                              // 11: no touch; 12: dips to 100 (tests 96..101)
  [102, 104, 95, 95.5]                                                                     // 13: closes below 96 → broken
]);

describe('atrWilder', () => {
  it('starts with the mean of the first N true ranges, then smooths', () => {
    const a = atrWilder(bars([[10, 12, 9, 11], [11, 13, 10, 12], [12, 15, 11, 14], [14, 14, 12, 13]]), 3);
    expect(a[0]).toBeNull();
    expect(a[1]).toBeNull();
    expect(a[2]).toBeCloseTo((3 + 3 + 4) / 3, 10);
    expect(a[3]).toBeCloseTo(((10 / 3) * 2 + 2) / 3, 10);
  });
});

describe('swings', () => {
  it('finds a 3/3 pivot and confirms it only after the 3rd right candle closes', () => {
    const sw = swings(scenario, opts).filter(s => s.kind === 'HIGH');
    expect(sw[0]).toMatchObject({ index: 3, price: 110, confirmedIndex: 6, confirmedAt: 7 * MIN5 });
  });
  it('rejects ties (a pivot must be strictly higher/lower)', () => {
    const flat = bars([[1, 2, 0, 1], [1, 2, 0, 1], [1, 2, 0, 1], [1, 2, 0, 1], [1, 2, 0, 1], [1, 2, 0, 1], [1, 2, 0, 1]]);
    expect(swings(flat, opts)).toEqual([]);
  });
});

describe('breaks of structure', () => {
  it('needs a CLOSE beyond the swing — a wick is not enough', () => {
    const wick = bars([...scenario.slice(0, 10).map(b => [b.open, b.high, b.low, b.close] as [number, number, number, number]), [107, 113, 106, 109]]);
    expect(breaks(wick, swings(wick, opts), opts).filter(b => b.side === 'BULLISH')).toEqual([]);
    const bos = breaks(scenario, swings(scenario, opts), opts).filter(b => b.side === 'BULLISH');
    expect(bos[0]).toMatchObject({ index: 10, close: 112, closedAt: 11 * MIN5 });
    expect(bos[0].swing.price).toBe(110);
  });
  it('breaks each swing only once', () => {
    const bos = breaks(scenario, swings(scenario, opts), opts).filter(b => b.side === 'BULLISH');
    expect(bos).toHaveLength(1);
  });
});

describe('candle close times', () => {
  it('caps intraday candles at the 15:30 IST session close and honours Bar.closeTime', async () => {
    const { candleClose } = await import('../src/analysis/orderBlockService.js');
    const ist = (hhmm: string) => Date.parse(`2026-12-15T${hhmm}:00+05:30`);
    expect(candleClose(ist('15:15'), '1h')).toBe(ist('15:30'));
    expect(candleClose(ist('14:15'), '1h')).toBe(ist('15:15'));
    expect(candleClose(ist('15:25'), '5m')).toBe(ist('15:30'));
    const withClose = scenario.map((b, i) => (i === 10 ? { ...b, closeTime: b.timestamp + 60_000 } : b));
    const bos = breaks(withClose, swings(withClose, opts), opts).find(b => b.side === 'BULLISH')!;
    expect(bos.closedAt).toBe(10 * MIN5 + 60_000);
  });
});

describe('order blocks', () => {
  it('takes the last down candle before the BOS move and follows it to tested and broken', () => {
    const { blocks } = orderBlocks(scenario, opts);
    const bull = blocks.find(b => b.side === 'BULLISH')!;
    expect(bull).toMatchObject({ obIndex: 7, top: 101, bottom: 96, bosIndex: 10, confirmedAt: 11 * MIN5, swingPrice: 110 });
    expect(bull.moveAtr).toBeGreaterThanOrEqual(1.5);
    expect(bull.testedAt).toBe(13 * MIN5);   // candle 12 traded into the zone
    expect(bull.brokenAt).toBe(14 * MIN5);   // candle 13 closed below 96
    expect(zoneState(bull, 11 * MIN5 - 1)).toBeNull();
    expect(zoneState(bull, 11 * MIN5)).toBe('FRESH');
    expect(zoneState(bull, 13 * MIN5)).toBe('TESTED');
    expect(zoneState(bull, 14 * MIN5)).toBe('BROKEN');
  });

  it('rejects a BOS whose move is smaller than minMoveAtr × ATR', () => {
    expect(orderBlocks(scenario, { ...opts, minMoveAtr: 50 }).blocks.filter(b => b.side === 'BULLISH')).toEqual([]);
  });

  it('never repaints: zones confirmed on a shorter history are identical (apart from later tests/breaks) on a longer one', () => {
    // Longer synthetic series with many swings (deterministic pseudo-random walk).
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const rows: [number, number, number, number][] = [];
    let p = 1000;
    for (let i = 0; i < 400; i++) {
      const o = p; const c = o + (rnd() - 0.5) * 20; const h = Math.max(o, c) + rnd() * 8; const l = Math.min(o, c) - rnd() * 8;
      rows.push([o, h, l, c]); p = c;
    }
    const all = bars(rows);
    const full = orderBlocks(all, opts).blocks;
    expect(full.length).toBeGreaterThan(3);
    for (const cut of [120, 200, 333]) {
      const prefix = orderBlocks(all.slice(0, cut), opts).blocks;
      for (const z of prefix) {
        const same = full.find(f => f.side === z.side && f.obIndex === z.obIndex);
        expect(same, `zone at ${z.obIndex} disappeared`).toBeDefined();
        const { testedAt: _t, brokenAt: _b, ...fixedPrefix } = z;
        const { testedAt: _t2, brokenAt: _b2, ...fixedFull } = same!;
        expect(fixedFull).toEqual(fixedPrefix);
        // Events already seen on the shorter history keep their time.
        if (z.testedAt != null) expect(same!.testedAt).toBe(z.testedAt);
        if (z.brokenAt != null) expect(same!.brokenAt).toBe(z.brokenAt);
      }
      // Every zone confirmed within the prefix's time is present in the prefix (nothing appears late).
      const lastClose = all[cut - 1].timestamp + MIN5;
      for (const f of full.filter(z => z.confirmedAt <= lastClose)) expect(prefix.some(z => z.side === f.side && z.obIndex === f.obIndex)).toBe(true);
    }
  });
});
