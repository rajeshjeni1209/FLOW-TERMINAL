import { describe, expect, it } from 'vitest';
import { STALE_TICK_MS, isTickStale } from '@flow/shared';
import { ServerMessage, decodeServerFrame } from '../src/infrastructure/SahiMarketDataProvider.js';

describe('stale tick rule', () => {
  it('marks ticks older than the threshold stale', () => {
    expect(isTickStale({ lastTradeTime: 1_000 }, 1_000 + STALE_TICK_MS + 1)).toBe(true);
    expect(isTickStale({ lastTradeTime: 1_000 }, 1_000 + STALE_TICK_MS)).toBe(false);
    expect(isTickStale(null)).toBe(true);
  });

  it('uses receive time for ticks without last_trade_time, only during market hours', () => {
    const mon1030Ist = Date.UTC(2026, 0, 12, 5, 0);   // Monday 10:30 IST
    const mon0127Ist = Date.UTC(2026, 0, 11, 19, 57); // Monday 01:27 IST (subscribe snapshot at night)
    expect(isTickStale({ lastTradeTime: null, receivedAt: mon1030Ist - 1_000 }, mon1030Ist)).toBe(false);
    expect(isTickStale({ lastTradeTime: null, receivedAt: mon1030Ist - STALE_TICK_MS - 1 }, mon1030Ist)).toBe(true);
    expect(isTickStale({ lastTradeTime: null, receivedAt: mon0127Ist - 1_000 }, mon0127Ist)).toBe(true);
  });
});

describe('Sahi protobuf frame decoding', () => {
  const encode = (payload: Record<string, unknown>) => ServerMessage.encode(ServerMessage.create(payload)).finish();

  it('decodes an LTP tick with prices kept in paise', () => {
    const frame = decodeServerFrame(encode({ ltpTick: { instrumentId: 42, exchangeSegment: 1, instrumentType: 2, lastTradePrice: 123456, lastTradeTime: 1700000000000 } }), 5);
    expect(frame).toEqual({ kind: 'tick', tick: { instrumentId: 42, exchangeSegment: 1, instrumentType: 2, lastTradePricePaise: 123456, lastTradeTime: 1700000000000, receivedAt: 5, stale: false } });
  });

  it('decodes depth levels and leaves an absent last_trade_time null', () => {
    const frame = decodeServerFrame(encode({ depthTick: { instrumentId: 7, lastTradePrice: 100, volumeToday: 50, bestBuys: [{ price: 99, qty: 10, numOrders: 2 }], bestSells: [{ price: 101, qty: 5, numOrders: 1 }] } }));
    expect(frame.kind).toBe('tick');
    if (frame.kind !== 'tick') return;
    expect(frame.tick.lastTradeTime).toBeNull();
    expect(frame.tick.quote?.volumeToday).toBe(50);
    expect(frame.tick.quote?.bestBuys).toEqual([{ price: 99, qty: 10, numOrders: 2 }]);
    expect(frame.tick.quote?.bestSells?.[0].price).toBe(101);
  });

  it('surfaces stream errors', () => {
    expect(decodeServerFrame(encode({ error: { code: 'BAD_ID', message: 'unknown instrument' } }))).toEqual({ kind: 'error', message: 'BAD_ID: unknown instrument' });
  });
});
