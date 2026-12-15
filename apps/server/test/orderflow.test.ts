import { describe, expect, it } from 'vitest';
import type { LiveTick } from '@flow/shared';
import { OrderFlowAnalytics } from '../src/application/OrderFlowAnalytics.js';

const tick = (price: number, volumeToday: number): LiveTick => ({
  instrumentId: 1, exchangeSegment: 1, instrumentType: 2, lastTradePricePaise: price, lastTradeTime: Date.now(), receivedAt: Date.now(), stale: false,
  quote: { lastTradePrice: price, lastTradeTime: Date.now(), lastTradeQty: 10, volumeToday, averagePrice: price, openPrice: price, highPrice: price, lowPrice: price,
    prevClosePrice: price, dprUpper: 0, dprLower: 0, yearlyHigh: 0, yearlyLow: 0, prevOpenInterest: null, openInterest: null, totalBuyQty: 300, totalSellQty: 100 }
});

describe('order-flow analytics', () => {
  it('signs volume deltas by the tick rule and ignores repeated quotes', () => {
    const flow = new OrderFlowAnalytics();
    flow.update(tick(100, 1000));
    expect(flow.update(tick(101, 1050)).estimatedCvd).toBe(50);   // uptick: +50
    expect(flow.update(tick(101, 1050)).estimatedCvd).toBe(50);   // same quote, no new volume
    expect(flow.update(tick(101, 1070)).estimatedCvd).toBe(70);   // zero tick keeps last (up) direction
    const last = flow.update(tick(99, 1100));                     // downtick: -30
    expect(last.estimatedCvd).toBe(40);
    expect(last.cvdLabel).toBe('ESTIMATED');
    expect(last.bidAskImbalance).toBeCloseTo(0.5);
  });
});
