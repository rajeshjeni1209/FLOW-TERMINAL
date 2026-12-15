import { describe, expect, it } from 'vitest';
import { BacktestEngine } from '../src/application/BacktestEngine.js';

const candle = (i: number, close: number, open = close) => ({ timestamp: i, open, high: Math.max(open, close) + 1, low: Math.min(open, close) - 1, close, volume: 100 });

describe('backtest engine', () => {
  it('refuses to produce a result from too little data', () => {
    const result = new BacktestEngine().run(1, '1d', Array.from({ length: 10 }, (_, i) => candle(i, 100 + i)));
    expect(result.trades).toEqual([]);
    expect(result.warning).toContain('Insufficient candles');
  });

  it('fills at the next bar open, never at the signal bar (no look-ahead)', () => {
    // Flat, then rising (entry signal), then falling (exit signal). Opens differ from closes so fill prices are traceable.
    const closes = [...Array(25).fill(100), ...Array.from({ length: 15 }, (_, i) => 101 + i * 2), ...Array.from({ length: 25 }, (_, i) => 128 - i * 3)];
    const candles = closes.map((c, i) => candle(i, c, c - 0.5));
    const result = new BacktestEngine().run(1, '1d', candles);
    expect(result.trades.length).toBe(1);
    const trade = result.trades[0];
    expect(trade.entryPrice).toBe(candles[trade.entryTime].open);
    expect(trade.exitPrice).toBe(candles[trade.exitTime].open);
    expect(result.grossReturnPaise).toBe(trade.pnl);
    expect(result.openPosition).toBe(false);
  });

  it('reports trade count from real trades only', () => {
    const flat = Array.from({ length: 60 }, (_, i) => candle(i, 100));
    expect(new BacktestEngine().run(1, '1d', flat).trades.length).toBe(0);
  });
});
