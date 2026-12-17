import { istMinutes, type LevelBar, type PriceLevel, type SrBand, type WickSetup } from '@flow/shared';

/*
 * The user's setup as exact rules (decided 2026-12-17, DEVELOPMENT_STATUS.md › Auto PAPER engine). Pure; prices in paise.
 *  1. Bands known at the open: swing S/R zones (earlier sessions) and previous-day high / low (± half the zone tolerance).
 *  2. Pin: the 6 previous 5-minute closes on one side of a band; the candle wicks into / through it and closes back on
 *     that side, with that wick ≥ 50 % of its range (support → lower wick, resistance → upper wick).
 *  3. Confirmation: the next candle closes in the trade direction (green above the pin close / red below it).
 *  4. Entry when the confirmation candle closes inside the window: buy the ATM CE (support) or PE (resistance).
 *  5. Stop = the underlying beyond the pin's wick; target = the near edge of the next band beyond 1R; no target → no trade.
 * Research (2021-11 → 2026-11, real option premiums, costs): 87 trades, PF 1.26 overall but PF 0.71 in 2021-11 → 2024-09.
 */

const FIVE_MIN = 300_000;
const hhmm = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
export const LOOKBACK = 6;
export const MIN_WICK = 0.5;

/** Bands from swing zones (their own low…high) and PDH / PDL (± tolerance / 2). */
export function bandsFor(zones: PriceLevel[], prev: { high: number; low: number }, tolerance: number): SrBand[] {
  const out: SrBand[] = zones.filter(z => z.zone).map(z => ({ name: `S/R ×${z.zone!.touches}${z.zone!.daily ? ' D' : ''}`, lo: z.zone!.low, hi: z.zone!.high }));
  out.push({ name: 'PDH', lo: prev.high - Math.round(tolerance / 2), hi: prev.high + Math.round(tolerance / 2) });
  out.push({ name: 'PDL', lo: prev.low - Math.round(tolerance / 2), hi: prev.low + Math.round(tolerance / 2) });
  return out.sort((a, b) => a.lo - b.lo);
}

/** Near edge of the first band entirely beyond `ref ± risk` in the trade direction; null when there is none. */
export function nextTarget(bands: SrBand[], side: 'CE' | 'PE', ref: number, risk: number): number | null {
  if (side === 'CE') return bands.filter(b => b.lo > ref + risk).sort((a, b) => a.lo - b.lo)[0]?.lo ?? null;
  return bands.filter(b => b.hi < ref - risk).sort((a, b) => b.hi - a.hi)[0]?.hi ?? null;
}

/**
 * Setups in a session's CLOSED 5-minute candles (ascending open times). Only setups whose confirmation candle closes
 * inside [windowStart, windowEnd] are returned. A candle is used only after it closed, so there is no look-ahead.
 */
export function findSetups(bars: LevelBar[], bands: SrBand[], window: { start: string; end: string }): WickSetup[] {
  const out: WickSetup[] = []; const ws = hhmm(window.start), we = hhmm(window.end);
  for (let i = LOOKBACK; i < bars.length - 1; i++) {
    const p = bars[i], c = bars[i + 1], range = p.high - p.low;
    if (range <= 0) continue;
    const decisionAt = c.timestamp + FIVE_MIN, m = istMinutes(decisionAt);
    if (m < ws || m > we) continue;
    const upper = p.high - Math.max(p.open, p.close), lower = Math.min(p.open, p.close) - p.low;
    const before = bars.slice(i - LOOKBACK, i);
    let side: WickSetup['side'] | null = null;
    let band = bands.find(b => p.low <= b.hi && p.close > b.hi && lower >= MIN_WICK * range && before.every(x => x.close > b.hi));
    if (band) side = 'CE';
    else {
      band = bands.find(b => p.high >= b.lo && p.close < b.lo && upper >= MIN_WICK * range && before.every(x => x.close < b.lo));
      if (band) side = 'PE';
    }
    if (!side || !band) continue;
    const confirmed = side === 'CE' ? c.close > c.open && c.close > p.close : c.close < c.open && c.close < p.close;
    if (!confirmed) continue;
    const stop = side === 'CE' ? p.low : p.high, risk = Math.abs(c.close - stop);
    if (risk <= 0) continue;
    out.push({ side, band, pinTime: p.timestamp, confirmTime: c.timestamp, decisionAt, stop, target: nextTarget(bands, side, c.close, risk), ref: c.close });
  }
  return out;
}

/** The last closed candle as a valid pin (confirmation still to come), or null. Same pin rules as findSetups. */
export function pendingPin(bars: LevelBar[], bands: SrBand[]): { side: 'CE' | 'PE'; band: SrBand; stop: number; pinTime: number } | null {
  const i = bars.length - 1; if (i < LOOKBACK) return null;
  const p = bars[i], range = p.high - p.low; if (range <= 0) return null;
  const upper = p.high - Math.max(p.open, p.close), lower = Math.min(p.open, p.close) - p.low, before = bars.slice(i - LOOKBACK, i);
  const sup = bands.find(b => p.low <= b.hi && p.close > b.hi && lower >= MIN_WICK * range && before.every(x => x.close > b.hi));
  if (sup) return { side: 'CE', band: sup, stop: p.low, pinTime: p.timestamp };
  const res = bands.find(b => p.high >= b.lo && p.close < b.lo && upper >= MIN_WICK * range && before.every(x => x.close < b.lo));
  return res ? { side: 'PE', band: res, stop: p.high, pinTime: p.timestamp } : null;
}

/** Exit decision on an underlying price: stop first (conservative), then target. */
export function exitFor(side: 'CE' | 'PE', stop: number, target: number, price: number): 'STOP' | 'TARGET' | null {
  if (side === 'CE' ? price <= stop : price >= stop) return 'STOP';
  if (side === 'CE' ? price >= target : price <= target) return 'TARGET';
  return null;
}

export const RULES = [
  'Bands known at the open: swing S/R zones of earlier sessions (15-minute + daily swings) and previous-day high / low.',
  'Pin: 6 closed 5-minute candles on one side of a band, then a candle wicks into it and closes back, wick ≥ 50 % of its range.',
  'Confirmation: the next candle closes in the trade direction beyond the pin close.',
  'Entry at the confirmation close inside the window: buy the ATM CE at support / PE at resistance (nearest expiry).',
  'Stop: underlying beyond the pin wick. Target: next band beyond 1R (no band → no trade). Time exit at the exit time.',
  'Limits: trades per day, one open position, daily loss, stop after consecutive losses. Stale data → no new entry.'
];
