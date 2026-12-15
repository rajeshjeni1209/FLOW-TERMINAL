/*
 * Market heatmap — treemap of the F&O universe grouped by sector.
 * Size: traded value today (volume × day VWAP from Sahi). Market cap is not available from Sahi.
 * Colour: % change, today's volume vs its N-day average daily volume, or near-month futures OI change.
 */

export const HEATMAP_COLOURS = ['PCT_CHANGE', 'VOLUME_RATIO', 'OI_CHANGE'] as const;
export type HeatmapColour = typeof HEATMAP_COLOURS[number];

export interface HeatmapStock {
  id: number;
  symbol: string;
  sector: string | null;
  /** % change vs previous close in basis points; null = no price. */
  pctBp: number | null;
  /** Traded value today in rupees (volume × day VWAP); null when Sahi gave no volume/VWAP. */
  tradedValue: number | null;
  volume: number | null;
  /** Average daily volume over the last `avgDays` completed sessions; null until computed. */
  avgVolume: number | null;
  /** volume / avgVolume (today's volume so far vs a full average day). */
  volumeRatio: number | null;
  /** Near-month future OI change vs previous day, basis points; null without futures data. */
  oiChangeBp: number | null;
  lastTradeTime: number | null;
}

export interface HeatmapSnapshot {
  asOf: number;
  lastTradeAt: number | null;
  /** Session the values belong to (IST date of the latest trade). */
  tradeDate: string | null;
  sizeBasis: 'TRADED_VALUE';
  stocks: HeatmapStock[];
  volumeAverage: { days: number; ready: number; total: number; running: boolean; computedFor: string | null; error: string | null };
}

export interface HeatmapSettings {
  /** Completed sessions in the average daily volume. */
  volumeAvgDays: number;
  /** % change at which the colour is fully saturated. */
  pctScale: number;
  /** OI change % at which the colour is fully saturated. */
  oiScale: number;
}

export interface Rect { x: number; y: number; w: number; h: number }

/**
 * Squarified treemap (Bruls, Huizing, van Wijk 2000): lays out `values` (any positive weights) inside `box`
 * with areas proportional to the values and aspect ratios close to 1. Returns one rect per input, same order.
 * Zero / negative / missing values get an empty rect at the box origin.
 */
export function squarify(values: number[], box: Rect): Rect[] {
  const out: Rect[] = values.map(() => ({ x: box.x, y: box.y, w: 0, h: 0 }));
  const items = values.map((v, i) => ({ v: Number.isFinite(v) && v > 0 ? v : 0, i })).filter(it => it.v > 0).sort((a, b) => b.v - a.v);
  const total = items.reduce((s, it) => s + it.v, 0);
  if (!items.length || box.w <= 0 || box.h <= 0) return out;
  const scale = (box.w * box.h) / total;
  let rest = { ...box };
  let row: { a: number; i: number }[] = [];
  const worst = (r: { a: number }[], side: number) => {
    const sum = r.reduce((s, it) => s + it.a, 0);
    let max = 0, min = Infinity;
    for (const it of r) { max = Math.max(max, it.a); min = Math.min(min, it.a); }
    return Math.max((side * side * max) / (sum * sum), (sum * sum) / (side * side * min));
  };
  const place = () => {
    const sum = row.reduce((s, it) => s + it.a, 0);
    const horizontal = rest.w >= rest.h; // lay the row along the shorter side
    if (horizontal) {
      const w = sum / rest.h;
      let y = rest.y;
      for (const it of row) { const h = it.a / w; out[it.i] = { x: rest.x, y, w, h }; y += h; }
      rest = { x: rest.x + w, y: rest.y, w: rest.w - w, h: rest.h };
    } else {
      const h = sum / rest.w;
      let x = rest.x;
      for (const it of row) { const w = it.a / h; out[it.i] = { x, y: rest.y, w, h }; x += w; }
      rest = { x: rest.x, y: rest.y + h, w: rest.w, h: rest.h - h };
    }
    row = [];
  };
  for (const it of items) {
    const a = it.v * scale;
    const side = Math.min(rest.w, rest.h);
    if (row.length && worst([...row, { a }], side) > worst(row, side)) place();
    row.push({ a, i: it.i });
  }
  if (row.length) place();
  return out;
}
