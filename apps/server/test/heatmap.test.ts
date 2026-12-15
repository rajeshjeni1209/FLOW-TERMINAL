import { describe, expect, it } from 'vitest';
import { istDayKey, squarify, type Rect } from '@flow/shared';
import { averageDailyVolume, tradedValueRupees, volumeRatio } from '../src/heatmap/analytics.js';

const area = (r: Rect) => r.w * r.h;
const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w - 1e-6 && b.x < a.x + a.w - 1e-6 && a.y < b.y + b.h - 1e-6 && b.y < a.y + a.h - 1e-6;

describe('squarify', () => {
  const box = { x: 10, y: 20, w: 600, h: 400 };
  const values = [500, 300, 200, 120, 80, 50, 30, 10, 6, 4];
  const rects = squarify(values, box);

  it('gives each value an area proportional to it and fills the box', () => {
    const total = values.reduce((a, b) => a + b, 0);
    rects.forEach((r, i) => expect(area(r)).toBeCloseTo(values[i] / total * box.w * box.h, 6));
    expect(rects.reduce((s, r) => s + area(r), 0)).toBeCloseTo(box.w * box.h, 6);
  });

  it('keeps every rect inside the box and without overlaps', () => {
    for (const r of rects) {
      expect(r.x).toBeGreaterThanOrEqual(box.x - 1e-6);
      expect(r.y).toBeGreaterThanOrEqual(box.y - 1e-6);
      expect(r.x + r.w).toBeLessThanOrEqual(box.x + box.w + 1e-6);
      expect(r.y + r.h).toBeLessThanOrEqual(box.y + box.h + 1e-6);
    }
    for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) expect(overlaps(rects[i], rects[j])).toBe(false);
  });

  it('keeps tiles reasonably square for the large values', () => {
    for (const r of rects.slice(0, 4)) expect(Math.max(r.w / r.h, r.h / r.w)).toBeLessThan(3);
  });

  it('returns rects in input order and gives zero/invalid values an empty rect', () => {
    const out = squarify([0, 10, -5, Number.NaN, 30], { x: 0, y: 0, w: 100, h: 100 });
    expect(out.map(area)).toEqual([0, 2500, 0, 0, 7500]);
    expect(squarify([], box)).toEqual([]);
    expect(squarify([1, 2], { x: 0, y: 0, w: 0, h: 50 }).map(area)).toEqual([0, 0]);
  });
});

describe('heatmap analytics', () => {
  it('traded value = volume × VWAP (paise → rupees)', () => {
    expect(tradedValueRupees(1000, 25_050)).toBe(250_500);
    expect(tradedValueRupees(null, 25_050)).toBeNull();
    expect(tradedValueRupees(0, 25_050)).toBeNull();
  });

  it('volume ratio needs both values', () => {
    expect(volumeRatio(300, 150)).toBe(2);
    expect(volumeRatio(300, null)).toBeNull();
    expect(volumeRatio(300, 0)).toBeNull();
  });

  const day = (d: string) => Date.parse(`${d}T03:45:00Z`); // 09:15 IST
  const candle = (d: string, v: number) => [day(d), 1, 1, 1, 1, v];

  it('averages the last N completed sessions, excluding today and zero-volume days', () => {
    const candles = [candle('2026-12-08', 100), candle('2026-12-09', 0), candle('2026-12-10', 200), candle('2026-12-11', 300), candle('2026-12-14', 400), candle('2026-12-15', 9999)];
    expect(averageDailyVolume(candles, '2026-12-15', 3, istDayKey)).toEqual({ avg: 300, used: 3 });
    expect(averageDailyVolume(candles, '2026-12-15', 4, istDayKey)).toEqual({ avg: 250, used: 4 });
  });

  it('is null when less than half the requested sessions exist', () => {
    expect(averageDailyVolume([candle('2026-12-14', 400)], '2026-12-15', 20, istDayKey)).toBeNull();
  });
});
