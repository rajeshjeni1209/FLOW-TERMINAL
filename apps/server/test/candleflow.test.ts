import { describe, expect, it } from 'vitest';
import type { LiveTick, MarketQuote } from '@flow/shared';
import { CandleFlowStore } from '../src/application/CandleFlowStore.js';

// Synthetic ticks test pure aggregation logic only (allowed by CLAUDE.md); they never feed the running app.
const T0915 = Date.UTC(2026, 0, 12, 3, 45); // 09:15 IST
const quote = (price: number, vol: number, bids: [number, number][] = [], asks: [number, number][] = []): MarketQuote => ({
  lastTradePrice: price, lastTradeTime: null, lastTradeQty: 0, volumeToday: vol, averagePrice: 0, openPrice: 0, highPrice: 0, lowPrice: 0,
  prevClosePrice: 0, dprUpper: 0, dprLower: 0, yearlyHigh: 0, yearlyLow: 0, prevOpenInterest: null, openInterest: null,
  totalBuyQty: 900, totalSellQty: 100,
  bestBuys: bids.map(([p, q]) => ({ price: p, qty: q, numOrders: 1 })), bestSells: asks.map(([p, q]) => ({ price: p, qty: q, numOrders: 1 }))
});
const tick = (at: number, q: MarketQuote): LiveTick => ({ instrumentId: 1, exchangeSegment: 1, instrumentType: 1, lastTradePricePaise: q.lastTradePrice, lastTradeTime: at, receivedAt: at, stale: false, quote: q });

describe('CandleFlowStore', () => {
  it('splits traded volume into estimated buy/sell by the tick rule and tracks OHLC per minute', () => {
    const s = new CandleFlowStore();
    s.add(tick(T0915 + 1_000, quote(100, 1_000)));            // first tick: no previous → no traded volume
    s.add(tick(T0915 + 5_000, quote(101, 1_050)));            // up → +50 buy
    s.add(tick(T0915 + 9_000, quote(101, 1_070)));            // unchanged price keeps "up" → +20 buy
    s.add(tick(T0915 + 20_000, quote(99, 1_100)));            // down → +30 sell
    const [c] = s.candles(1, '1m');
    expect(c).toMatchObject({ time: T0915, open: 100, high: 101, low: 99, close: 99, volume: 100, buyEst: 70, sellEst: 30, delta: 40, ticks: 4 });
    expect(s.since(1)).toBe(T0915);
  });

  it('uses visible depth levels for book totals and records the largest bid / ask of the candle', () => {
    const s = new CandleFlowStore();
    s.add(tick(T0915 + 1_000, quote(100, 0, [[9_900, 10], [9_800, 500]], [[10_100, 30]])));
    s.add(tick(T0915 + 2_000, quote(100, 0, [[9_900, 20]], [[10_100, 40], [10_200, 700]])));
    const [c] = s.candles(1, '1m');
    expect(c.depth).toBe(true);
    expect(c.bigBid).toMatchObject({ price: 9_800, qty: 500 });
    expect(c.bigAsk).toMatchObject({ price: 10_200, qty: 700 });
    expect([c.bidTotal, c.askTotal]).toEqual([20, 740]);   // the book at the candle's last tick
    expect(c.imbalance).toBeCloseTo((20 - 740) / 760, 10);
  });

  it('falls back to total buy/sell quantity without depth levels', () => {
    const s = new CandleFlowStore();
    s.add(tick(T0915, quote(100, 0)));
    expect(s.candles(1, '1m')[0]).toMatchObject({ depth: false, bidTotal: 900, askTotal: 100 });
  });

  it('merges minutes into 09:15-aligned 5-minute candles', () => {
    const s = new CandleFlowStore();
    for (let m = 0; m < 7; m++) s.add(tick(T0915 + m * 60_000, quote(100 + m, 1_000 + m * 10)));
    const five = s.candles(1, '5m');
    expect(five.map(c => c.time)).toEqual([T0915, T0915 + 5 * 60_000]);
    expect(five[0]).toMatchObject({ open: 100, close: 104, high: 104, low: 100, volume: 40, buyEst: 40 });
  });

  it("ignores stale ticks such as the after-hours snapshot sent on subscribe", () => {
    const s = new CandleFlowStore();
    const late = tick(T0915, quote(100, 0));
    s.add({ ...late, receivedAt: T0915 + 60_000 });                                         // trade time 60 s old
    s.add({ ...late, lastTradeTime: null, receivedAt: Date.UTC(2026, 0, 12, 17, 45) });     // 23:15 IST, no trade time
    expect(s.candles(1, "1m")).toEqual([]);
    expect(s.since(1)).toBeNull();
  });

  it("classes volume against the previous best bid / ask and builds footprint rows per price (ESTIMATED)", () => {
    const s = new CandleFlowStore();
    s.add(tick(T0915 + 1_000, quote(10_000, 1_000, [[9_995, 10]], [[10_005, 10]])));
    s.add(tick(T0915 + 2_000, quote(10_005, 1_040, [[10_000, 10]], [[10_010, 10]])));   // at prev ask → 40 buy @ 100.05
    s.add(tick(T0915 + 3_000, quote(10_000, 1_065, [[9_995, 10]], [[10_005, 10]])));    // at prev bid → 25 sell @ 100.00
    s.add(tick(T0915 + 4_000, quote(10_000, 1_075, [[9_990, 10]], [[10_010, 10]])));    // between bid/ask, unchanged price → tick rule keeps "down" → 10 sell
    s.add(tick(T0915 + 61_000, quote(10_005, 1_080, [[10_000, 10]], [[10_005, 10]])));  // next minute: price ≥ prev ask 100.10? no; > prev price → tick rule up → 5 buy
    const [m1, m2] = s.candles(1, "1m");
    expect(m1).toMatchObject({ volume: 75, buyEst: 40, sellEst: 35, delta: 5 });
    expect(m1.levels).toEqual([{ price: 10_005, buy: 40, sell: 0, volume: 40 }, { price: 10_000, buy: 0, sell: 35, volume: 35 }]);
    expect(m2.levels).toEqual([{ price: 10_005, buy: 5, sell: 0, volume: 5 }]);
    const [five] = s.candles(1, "5m");
    expect(five.levels).toEqual([{ price: 10_005, buy: 45, sell: 0, volume: 45 }, { price: 10_000, buy: 0, sell: 35, volume: 35 }]);
    expect(m1.levels[0]).not.toBe(s.candles(1, "1m")[0].levels[0]);                     // callers get copies
  });
});
