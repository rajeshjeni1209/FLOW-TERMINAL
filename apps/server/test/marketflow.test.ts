import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, advanceDecline, rankOrder } from '@flow/shared';
import { buildFrames, classifyOi, pctChangeBp, rowsFromCandles, type FlowRow } from '../src/marketflow/analytics.js';
import { parseNifty500 } from '../src/marketflow/sectors.js';

const s = DEFAULT_SETTINGS.marketFlow;

describe('pctChangeBp', () => {
  it('returns basis points vs the reference', () => {
    expect(pctChangeBp(10_100, 10_000)).toBe(100);
    expect(pctChangeBp(9_950, 10_000)).toBe(-50);
  });
  it('is null when a price is missing or not positive', () => {
    expect(pctChangeBp(null, 10_000)).toBeNull();
    expect(pctChangeBp(10_000, null)).toBeNull();
    expect(pctChangeBp(10_000, 0)).toBeNull();
  });
});

describe('classifyOi', () => {
  it('maps the four price/OI combinations', () => {
    expect(classifyOi(50, 120, s)).toBe('LONG_BUILDUP');
    expect(classifyOi(50, -120, s)).toBe('SHORT_COVERING');
    expect(classifyOi(-50, 120, s)).toBe('SHORT_BUILDUP');
    expect(classifyOi(-50, -120, s)).toBe('LONG_UNWINDING');
  });
  it('is NEUTRAL inside the neutral bands and null without futures data', () => {
    expect(classifyOi(0, 120, s)).toBe('NEUTRAL');
    expect(classifyOi(50, 40, { priceNeutralPct: 0, oiNeutralPct: 0.5 })).toBe('NEUTRAL');
    expect(classifyOi(30, 120, { priceNeutralPct: 0.5, oiNeutralPct: 0 })).toBe('NEUTRAL');
    expect(classifyOi(null, 120, s)).toBeNull();
    expect(classifyOi(50, null, s)).toBeNull();
  });
});

describe('advanceDecline / rankOrder', () => {
  it('counts advances, declines and unchanged; ignores missing prices', () => {
    expect(advanceDecline([100, -20, 0, null, 5])).toEqual({ advances: 2, declines: 1, unchanged: 1, ratio: 2 });
    expect(advanceDecline([100, -20, 5], 10)).toEqual({ advances: 1, declines: 1, unchanged: 1, ratio: 1 });
    expect(advanceDecline([100]).ratio).toBeNull();
  });
  it('ranks best first, stable on ties, skips nulls and respects the filter', () => {
    expect(rankOrder([10, null, 30, 10, -5])).toEqual([2, 0, 3, 4]);
    expect(rankOrder([10, null, 30, 10, -5], i => i !== 2)).toEqual([0, 3, 4]);
  });
});

const row = (instrumentId: number, minute: number, ltp: number, extra: Partial<FlowRow> = {}): FlowRow =>
  ({ instrumentId, minute, ltp, prevClose: 1000, volume: null, futLtp: null, futPrevClose: null, futOi: null, futPrevOi: null, ...extra });

describe('buildFrames', () => {
  it('builds one frame per minute and carries a stock forward when it has no row (never interpolates)', () => {
    const frames = buildFrames([1, 2], [row(1, 60_000, 1010), row(2, 60_000, 990), row(1, 120_000, 1020)], s);
    expect(frames.map(f => f.t)).toEqual([60_000, 120_000]);
    expect(frames[0].pct).toEqual([100, -100]);
    expect(frames[1].pct).toEqual([200, -100]);
  });
  it('is null before a stock first trades and ignores ids outside the universe', () => {
    const frames = buildFrames([1, 2], [row(1, 60_000, 1010), row(9, 60_000, 500), row(2, 120_000, 1000)], s);
    expect(frames[0].pct).toEqual([100, null]);
    expect(frames[1].pct).toEqual([100, 0]);
  });
  it('labels OI from the future when its data is present', () => {
    const [frame] = buildFrames([1], [row(1, 60_000, 1010, { futLtp: 1012, futPrevClose: 1000, futOi: 1100, futPrevOi: 1000 })], s);
    expect(frame.oi).toEqual([0]); // LONG_BUILDUP
  });
});

describe('rowsFromCandles', () => {
  const cash = [[120_000, 0, 0, 0, 1020, 30], [60_000, 0, 0, 0, 1010, 10]];
  it('uses cash closes, cumulative volume, and carries the future forward', () => {
    const fut = [[60_000, 0, 0, 0, 1011, 5, 5000]];
    const rows = rowsFromCandles(7, cash, fut, { prevClose: 1000, futPrevClose: 1000, futPrevOi: 4800 });
    expect(rows.map(r => [r.minute, r.ltp, r.volume, r.futLtp, r.futOi])).toEqual([[60_000, 1010, 10, 1011, 5000], [120_000, 1020, 40, 1011, 5000]]);
  });
  it('leaves futures fields null when the future has not traded yet or reports no OI', () => {
    const rows = rowsFromCandles(7, cash, [[120_000, 0, 0, 0, 1015, 5, 0]], { prevClose: 1000, futPrevClose: null, futPrevOi: null });
    expect(rows[0].futLtp).toBeNull();
    expect(rows[1].futLtp).toBe(1015);
    expect(rows[1].futOi).toBeNull();
  });
});

describe('parseNifty500', () => {
  it('reads symbol and industry columns', () => {
    const csv = '﻿Company Name,Industry,Symbol,Series,ISIN Code\n360 ONE WAM Ltd.,Financial Services,360ONE,EQ,INE466L01038\nBad row,,X,EQ,Y\n';
    expect(parseNifty500(csv)).toEqual([{ symbol: '360ONE', industry: 'Financial Services' }]);
  });
});
