import { describe, expect, it } from 'vitest';
import { SahiRestMarketDataProvider } from '../src/infrastructure/SahiRestMarketDataProvider.js';
import type { SahiAuthService } from '../src/infrastructure/SahiAuthService.js';

// Synthetic 1m rows (pure paging logic; no Sahi call, nothing reaches the running app).
const MIN = 60_000;
const START = Date.UTC(2026, 11, 14, 3, 45); // 09:15 IST
const row = (i: number) => [START + i * MIN, 100 + i, 101 + i, 99 + i, 100.5 + i, 10];

/** Provider whose single-page fetch serves `total` 1m rows newest-first in pages of `pageSize`, like Sahi's has_more. */
function provider(total: number, pageSize: number) {
  const p = new SahiRestMarketDataProvider({} as SahiAuthService);
  const calls: { from: number; to: number }[] = [];
  p.getCandles = async (instrumentId, size, from, to) => {
    calls.push({ from, to });
    const inRange = Array.from({ length: total }, (_, i) => row(i)).filter(r => r[0]! >= from && r[0]! <= to);
    const page = inRange.slice(-pageSize);
    return { instrumentId, size, candles: page, hasMore: inRange.length > pageSize };
  };
  return { p, calls };
}

describe('candle range paging', () => {
  it('follows has_more backwards until the range is covered', async () => {
    const { p, calls } = provider(25, 10);
    const r = await p.getCandleRange(1, '1m', START, START + 24 * MIN);
    expect(calls).toHaveLength(3);
    expect(r.candles).toHaveLength(25);
    expect(r.candles[0]![0]).toBe(START);
    expect(r.candles.map(c => c[0])).toEqual([...r.candles.map(c => c[0])].sort((a, b) => a! - b!));
    expect(r.hasMore).toBe(false);
  });

  it('builds 2m from all merged 1m pages, so no 2-minute window is split at a page boundary', async () => {
    const { p } = provider(24, 7); // odd page size: boundaries fall inside 2-minute windows
    const r = await p.getCandleRange(1, '2m', START, START + 23 * MIN);
    expect(r.size).toBe('2m');
    expect(r.candles).toHaveLength(12);
    expect(r.candles[0]).toEqual([START, 100, 102, 99, 101.5, 20]);
  });

  it('stops at the page cap and reports that more data exists', async () => {
    const { p, calls } = provider(50, 10);
    const r = await p.getCandleRange(1, '1m', START, START + 49 * MIN, false, false, 2);
    expect(calls).toHaveLength(2);
    expect(r.candles).toHaveLength(20);
    expect(r.hasMore).toBe(true);
  });
});
