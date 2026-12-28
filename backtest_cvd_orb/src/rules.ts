// Pure setup rules: no I/O. Rows are 1-minute candles indexed by IST minute-of-day of the candle OPEN label
// (555 = 09:15 row, which closes at 09:16). `close[m]` is the minute close; OHLC arrays are optional (Sahi).

export type Dir = 'LONG' | 'SHORT';
export interface Bars { close: (number | undefined)[]; open?: (number | undefined)[]; high?: (number | undefined)[]; low?: (number | undefined)[] }
export const ROW = (hh: number, mm: number) => hh * 60 + mm;
export const R0915 = ROW(9, 15), R1014 = ROW(10, 14), R0929 = ROW(9, 29), R1514 = ROW(15, 14), R1515 = ROW(15, 15);

/** High/low over rows [from, to]. Close-based uses closes; OHLC-based uses high/low. null if any row is missing. */
export function range(b: Bars, from: number, to: number, useOhlc: boolean): { hi: number; lo: number } | null {
  let hi = -Infinity, lo = Infinity;
  for (let m = from; m <= to; m++) {
    const h = useOhlc ? b.high?.[m] : b.close[m], l = useOhlc ? b.low?.[m] : b.close[m];
    if (h == null || l == null) return null;
    hi = Math.max(hi, h); lo = Math.min(lo, l);
  }
  return { hi, lo };
}

/** ORB60: hourly candles 10:15-11:14, 11:15-12:14, 12:15-13:14, 13:15-14:14; first one whose close is outside the range. */
export const ORB60_SIGNAL_ROWS = [ROW(11, 14), ROW(12, 14), ROW(13, 14), ROW(14, 14)];
export function firstCloseOutside(b: Bars, rows: number[], hi: number, lo: number): { dir: Dir; row: number } | null {
  for (const r of rows) {
    const c = b.close[r];
    if (c == null) continue;
    if (c > hi) return { dir: 'LONG', row: r };
    if (c < lo) return { dir: 'SHORT', row: r };
  }
  return null;
}

/** ORB15: 2-minute candles aligned to 09:30 ([09:30,09:31], [09:32,09:33], ...); last one closes by 14:45 (rows 14:42-14:43). */
export const ORB15_SIGNAL_ROWS = (() => { const a: number[] = []; for (let s = ROW(9, 30); s + 1 <= ROW(14, 44) - 1; s += 2) a.push(s + 1); return a; })();

export type ExitReason = 'STOP' | 'TARGET' | 'TIME';
export interface SpotExit { reason: ExitReason; row: number; spotExit: number; gap: boolean }

/**
 * Walks rows (fromRow..lastRow) and returns the first stop/target event.
 * Close-based (useOhlc=false): a row's CLOSE at/beyond the stop (or target) triggers; the spot reference is that close
 * for a stop (worse fill), the target level for a target.
 * OHLC-based: a row that OPENS beyond the stop fills at the open (gap, worse); low/high touches fill at the level;
 * stop and target touched in the same row -> stop first (no finer data).
 * No event -> TIME exit with the close of lastRow as spot reference.
 */
export function walkExit(b: Bars, dir: Dir, fromRow: number, lastRow: number, stop: number, target: number | null, useOhlc: boolean): SpotExit {
  const s = dir === 'LONG' ? 1 : -1;
  const beyondStop = (p: number) => s * (p - stop) <= 0;
  const beyondTarget = (p: number) => target != null && s * (p - target) >= 0;
  let lastClose: number | undefined;
  for (let m = fromRow; m <= lastRow; m++) {
    const c = b.close[m];
    if (c == null) continue;
    lastClose = c;
    if (!useOhlc) {
      if (beyondStop(c)) return { reason: 'STOP', row: m, spotExit: c, gap: c !== stop };
      if (beyondTarget(c)) return { reason: 'TARGET', row: m, spotExit: target!, gap: false };
      continue;
    }
    const o = b.open?.[m] ?? c, h = b.high?.[m] ?? c, l = b.low?.[m] ?? c;
    if (beyondStop(o)) return { reason: 'STOP', row: m, spotExit: o, gap: true };
    if (target != null && beyondTarget(o)) return { reason: 'TARGET', row: m, spotExit: target, gap: false };
    const adverse = dir === 'LONG' ? l : h, favourable = dir === 'LONG' ? h : l;
    if (beyondStop(adverse)) return { reason: 'STOP', row: m, spotExit: stop, gap: false };
    if (target != null && beyondTarget(favourable)) return { reason: 'TARGET', row: m, spotExit: target, gap: false };
  }
  return { reason: 'TIME', row: lastRow, spotExit: lastClose ?? NaN, gap: false };
}

export const atmStrike = (spot: number, step = 50) => Math.round(spot / step) * step;

// ---------- costs ----------
export interface CostRates { brokeragePerOrder: number; sttSellPct: number; txnPct: number; sebiPerCrore: number; stampBuyPct: number; gstPct: number }
/** Charges in rupees for one round trip of a BOUGHT option: buy at `buy`, sell at `sell` (premium per unit), `qty` units. */
export function roundTripCharges(buy: number, sell: number, qty: number, r: CostRates) {
  const buyTo = buy * qty, sellTo = sell * qty, turnover = buyTo + sellTo;
  const brokerage = 2 * r.brokeragePerOrder;
  const stt = sellTo * r.sttSellPct / 100;
  const txn = turnover * r.txnPct / 100;
  const sebi = turnover * r.sebiPerCrore / 1e7;
  const stamp = buyTo * r.stampBuyPct / 100;
  const gst = (brokerage + txn + sebi) * r.gstPct / 100;
  return { brokerage, stt, txn, sebi, stamp, gst, total: brokerage + stt + txn + sebi + stamp + gst };
}

// ---------- statistics ----------
export function maxDrawdown(pnl: number[]) {
  let eq = 0, peak = 0, dd = 0;
  for (const x of pnl) { eq += x; peak = Math.max(peak, eq); dd = Math.min(dd, eq - peak); }
  return dd;
}
export function longestLosingStreak(pnl: number[]) {
  let cur = 0, best = 0;
  for (const x of pnl) { cur = x < 0 ? cur + 1 : 0; best = Math.max(best, cur); }
  return best;
}
export function profitFactor(pnl: number[]) {
  const w = pnl.filter((x) => x > 0).reduce((a, b) => a + b, 0), l = -pnl.filter((x) => x < 0).reduce((a, b) => a + b, 0);
  return l === 0 ? (w > 0 ? Infinity : NaN) : w / l;
}
/** Deterministic PRNG (mulberry32) so every run is reproducible. */
export function rng(seed: number) {
  return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export function bootstrapMeanCI(x: number[], runs: number, seed: number): [number, number] {
  if (!x.length) return [NaN, NaN];
  const r = rng(seed), means: number[] = [];
  for (let k = 0; k < runs; k++) { let s = 0; for (let i = 0; i < x.length; i++) s += x[Math.floor(r() * x.length)]; means.push(s / x.length); }
  means.sort((a, b) => a - b);
  return [means[Math.floor(runs * 0.025)], means[Math.floor(runs * 0.975)]];
}
