import { describe, expect, it } from 'vitest';
import type { Candle } from '@flow/shared';
import { averageBefore, ema, highestBefore, imbalance, lowestBefore, rollingVwap, sessionVwap, sma } from '../src/strategy/indicators.js';

const IST_0915 = Date.UTC(2026, 0, 12, 3, 45); // Mon 12 Jan 2026, 09:15 IST
const c = (timestamp: number, high: number, low: number, close: number, volume: number): Candle => ({ timestamp, open: close, high, low, close, volume });

describe('sma', () => {
  it('averages a sliding window and is null during warm-up', () => {
    expect(sma([1, 2, 3, 4, 5], 3)).toEqual([null, null, 2, 3, 4]);
  });
});

describe('ema', () => {
  it('seeds with the SMA of the first period, then applies k = 2/(n+1)', () => {
    // seed = (1+2+3)/3 = 2; k = 0.5 → 4*.5+2*.5 = 3 → 4 → 5
    expect(ema([1, 2, 3, 4, 5, 6], 3)).toEqual([null, null, 2, 3, 4, 5]);
  });
  it('returns all nulls when there is less data than the period', () => {
    expect(ema([1, 2], 3)).toEqual([null, null]);
  });
  it('matches a hand-computed value for period 9', () => {
    const values = [10, 11, 12, 13, 14, 15, 16, 17, 18, 30];
    const k = 2 / 10; const seed = 14; // mean of 10..18
    expect(ema(values, 9)[9]).toBeCloseTo(30 * k + seed * (1 - k), 10);
  });
});

describe('VWAP', () => {
  it('session VWAP accumulates typical price × volume and resets each IST day', () => {
    const day2 = IST_0915 + 86_400_000;
    const v = sessionVwap([c(IST_0915, 12, 8, 10, 100), c(IST_0915 + 300_000, 22, 18, 20, 300), c(day2, 32, 28, 30, 10)]);
    expect(v[0]).toBe(10);
    expect(v[1]).toBe((10 * 100 + 20 * 300) / 400); // 17.5
    expect(v[2]).toBe(30); // new session
  });
  it('session VWAP is null until the session has volume', () => {
    expect(sessionVwap([c(IST_0915, 12, 8, 10, 0)])).toEqual([null]);
  });
  it('rolling VWAP uses exactly the trailing period', () => {
    const candles = [c(1, 12, 8, 10, 100), c(2, 22, 18, 20, 100), c(3, 32, 28, 30, 300)];
    expect(rollingVwap(candles, 2)).toEqual([null, 15, (20 * 100 + 30 * 300) / 400]);
  });
});

describe('lookback helpers exclude the current index', () => {
  const values = [1, 5, 3, 2];
  it('highest / lowest / average of the N values before `end`', () => {
    expect(highestBefore(values, 3, 3)).toBe(5);
    expect(lowestBefore(values, 3, 3)).toBe(1);
    expect(averageBefore(values, 3, 3)).toBe(3);
    expect(highestBefore(values, 3, 2)).toBe(5); // values[1..2], not values[3]
  });
  it('return null without enough history', () => {
    expect(highestBefore(values, 2, 3)).toBeNull();
    expect(lowestBefore(values, 0, 1)).toBeNull();
    expect(averageBefore(values, 1, 2)).toBeNull();
  });
});

describe('imbalance', () => {
  it('is (bid − ask) / (bid + ask) and null when the book is empty', () => {
    expect(imbalance(300, 100)).toBe(0.5);
    expect(imbalance(100, 300)).toBe(-0.5);
    expect(imbalance(0, 0)).toBeNull();
  });
});
