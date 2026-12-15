import type { Candle } from '@flow/shared';

const IST_MS = 19_800_000;
const DAY_MS = 86_400_000;
/** IST calendar day as an integer (cheap; equivalent to comparing istDayKey strings). */
const istDayNumber = (ms: number) => Math.floor((ms + IST_MS) / DAY_MS);

/*
 * Pure indicator functions. Output arrays are index-aligned with the input; entries that cannot be
 * computed yet (warm-up) are null — never back-filled or extrapolated.
 */

export function sma(values: number[], period: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

/** Standard EMA: seeded with the SMA of the first `period` values, then k = 2 / (period + 1). */
export function ema(values: number[], period: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  if (values.length < period) return out;
  const k = 2 / (period + 1);
  let prev = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  out[period - 1] = prev;
  for (let i = period; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

/**
 * Wilder RSI: seeded with the simple average gain/loss of the first `period` changes, then smoothed with 1/period.
 * Null during warm-up. 100 when there was no loss, 50 when the window had neither gains nor losses.
 */
export function rsi(values: number[], period: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  if (values.length <= period) return out;
  let gain = 0; let loss = 0;
  for (let i = 1; i <= period; i++) { const ch = values[i] - values[i - 1]; gain += Math.max(ch, 0); loss += Math.max(-ch, 0); }
  gain /= period; loss /= period;
  const value = () => (gain === 0 && loss === 0 ? 50 : loss === 0 ? 100 : 100 - 100 / (1 + gain / loss));
  out[period] = value();
  for (let i = period + 1; i < values.length; i++) {
    const ch = values[i] - values[i - 1];
    gain = (gain * (period - 1) + Math.max(ch, 0)) / period;
    loss = (loss * (period - 1) + Math.max(-ch, 0)) / period;
    out[i] = value();
  }
  return out;
}

const typical = (c: Candle) => (c.high + c.low + c.close) / 3;

/**
 * Session VWAP from candles (typical price × volume), reset at each IST trading day.
 * An approximation from OHLCV — not the exchange's tick-level VWAP. Null while the day's volume is 0.
 */
export function sessionVwap(candles: Candle[]): (number | null)[] {
  const out: (number | null)[] = [];
  let day = -1; let pv = 0; let vol = 0;
  for (const c of candles) {
    const key = istDayNumber(c.timestamp);
    if (key !== day) { day = key; pv = 0; vol = 0; }
    pv += typical(c) * c.volume; vol += c.volume;
    out.push(vol > 0 ? pv / vol : null);
  }
  return out;
}

/** VWAP over the trailing `period` candles (used for daily candles, where a session VWAP is meaningless). */
export function rollingVwap(candles: Candle[], period: number): (number | null)[] {
  return candles.map((_, i) => {
    if (i < period - 1) return null;
    let pv = 0; let vol = 0;
    for (let j = i - period + 1; j <= i; j++) { pv += typical(candles[j]) * candles[j].volume; vol += candles[j].volume; }
    return vol > 0 ? pv / vol : null;
  });
}

/** Max of `values[end-period .. end-1]` — i.e. the `period` values BEFORE index `end`. Null if not enough history. */
export function highestBefore(values: number[], end: number, period: number): number | null {
  if (end - period < 0) return null;
  let max = -Infinity;
  for (let i = end - period; i < end; i++) max = Math.max(max, values[i]);
  return max;
}

export function lowestBefore(values: number[], end: number, period: number): number | null {
  if (end - period < 0) return null;
  let min = Infinity;
  for (let i = end - period; i < end; i++) min = Math.min(min, values[i]);
  return min;
}

export function averageBefore(values: number[], end: number, period: number): number | null {
  if (end - period < 0) return null;
  let sum = 0;
  for (let i = end - period; i < end; i++) sum += values[i];
  return sum / period;
}

/** (bid − ask) / (bid + ask) in [−1, 1]; null when both are zero. */
export function imbalance(bidQty: number, askQty: number): number | null {
  const total = bidQty + askQty;
  return total > 0 ? (bidQty - askQty) / total : null;
}
