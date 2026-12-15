/*
 * Market structure on CLOSED candles only — swings, breaks of structure, order blocks.
 * Pure functions; candle timestamps are Sahi OPEN times, so a candle's close time = timestamp + intervalMs.
 *
 * Definitions (user spec 2026-12-15, defaults editable in settings):
 * - Swing high/low: a pivot whose high (low) is strictly above (below) the `left` candles before and the `right`
 *   candles after it. It only exists once the `right`-th candle after it has CLOSED (confirmation).
 * - Break of structure (BOS): a candle CLOSES beyond the last confirmed, not-yet-broken swing.
 * - Bullish order block: the last down candle (close < open) before the up move that caused a bullish BOS
 *   (searched back from the BOS candle, at most `maxObLookback` candles). Bearish: the last up candle before a bearish BOS.
 * - The move (bullish: BOS close − OB low; bearish: OB high − BOS close) must be ≥ `minMoveAtr` × ATR(`atrPeriod`, Wilder)
 *   measured at the BOS candle.
 * - Zone = OB candle's high..low. It appears when the BOS candle closes (`confirmedAt`) and never changes afterwards.
 * - Tested: a later candle trades into the zone without closing beyond its far side. Broken: a later candle CLOSES
 *   beyond the far side (bullish: below the low; bearish: above the high).
 */

/** `closeTime` overrides open + intervalMs (e.g. the last 1h candle of a session closes at 15:30, not 16:15). */
export interface Bar { timestamp: number; open: number; high: number; low: number; close: number; closeTime?: number }

const closeOf = (b: Bar, o: Pick<StructureOptions, 'intervalMs'>) => b.closeTime ?? b.timestamp + o.intervalMs;

export interface StructureOptions {
  pivotLeft: number;
  pivotRight: number;
  atrPeriod: number;
  minMoveAtr: number;
  maxObLookback: number;
  /** Candle length in ms (close time = open time + intervalMs). */
  intervalMs: number;
}

export interface Swing { kind: 'HIGH' | 'LOW'; index: number; time: number; price: number; confirmedIndex: number; confirmedAt: number }
export interface StructureBreak { side: 'BULLISH' | 'BEARISH'; index: number; time: number; closedAt: number; close: number; swing: Swing }
export type ZoneState = 'FRESH' | 'TESTED' | 'BROKEN';
export interface OrderBlock {
  side: 'BULLISH' | 'BEARISH';
  obIndex: number;
  /** OB candle open time. */
  obTime: number;
  top: number;
  bottom: number;
  bosIndex: number;
  bosTime: number;
  /** Close time of the BOS candle — the zone does not exist before this. */
  confirmedAt: number;
  swingPrice: number;
  atr: number;
  moveAtr: number;
  /** Close time of the first candle that traded into the zone without breaking it. */
  testedAt: number | null;
  /** Close time of the first candle that closed beyond the far side. */
  brokenAt: number | null;
}

/** True range series and Wilder ATR (first value = simple mean of the first `period` TRs). null before it exists. */
export function atrWilder(bars: Bar[], period: number): (number | null)[] {
  const out: (number | null)[] = bars.map(() => null);
  let prev: number | null = null;
  let sum = 0;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const tr = i === 0 ? b.high - b.low : Math.max(b.high - b.low, Math.abs(b.high - bars[i - 1].close), Math.abs(b.low - bars[i - 1].close));
    if (i < period) {
      sum += tr;
      if (i === period - 1) { prev = sum / period; out[i] = prev; }
      continue;
    }
    prev = (prev! * (period - 1) + tr) / period;
    out[i] = prev;
  }
  return out;
}

export function swings(bars: Bar[], o: Pick<StructureOptions, 'pivotLeft' | 'pivotRight' | 'intervalMs'>): Swing[] {
  const out: Swing[] = [];
  for (let i = o.pivotLeft; i + o.pivotRight < bars.length; i++) {
    let isHigh = true, isLow = true;
    for (let k = i - o.pivotLeft; k <= i + o.pivotRight && (isHigh || isLow); k++) {
      if (k === i) continue;
      if (bars[k].high >= bars[i].high) isHigh = false;
      if (bars[k].low <= bars[i].low) isLow = false;
    }
    const confirmedIndex = i + o.pivotRight;
    const confirmedAt = closeOf(bars[confirmedIndex], o);
    if (isHigh) out.push({ kind: 'HIGH', index: i, time: bars[i].timestamp, price: bars[i].high, confirmedIndex, confirmedAt });
    if (isLow) out.push({ kind: 'LOW', index: i, time: bars[i].timestamp, price: bars[i].low, confirmedIndex, confirmedAt });
  }
  return out;
}

/** Each confirmed swing can be broken once; a newer confirmed swing replaces the previous one as "the last swing". */
export function breaks(bars: Bar[], sw: Swing[], o: Pick<StructureOptions, 'intervalMs'>): StructureBreak[] {
  const byConfirm = [...sw].sort((a, b) => a.confirmedIndex - b.confirmedIndex || a.index - b.index);
  const out: StructureBreak[] = [];
  let lastHigh: Swing | null = null, lastLow: Swing | null = null;
  let s = 0;
  for (let k = 0; k < bars.length; k++) {
    // Only swings confirmed by a candle that closed before candle k.
    while (s < byConfirm.length && byConfirm[s].confirmedIndex < k) {
      const w = byConfirm[s++];
      if (w.kind === 'HIGH') lastHigh = w; else lastLow = w;
    }
    const b = bars[k];
    if (lastHigh && b.close > lastHigh.price) {
      out.push({ side: 'BULLISH', index: k, time: b.timestamp, closedAt: closeOf(b, o), close: b.close, swing: lastHigh });
      lastHigh = null;
    }
    if (lastLow && b.close < lastLow.price) {
      out.push({ side: 'BEARISH', index: k, time: b.timestamp, closedAt: closeOf(b, o), close: b.close, swing: lastLow });
      lastLow = null;
    }
  }
  return out;
}

export function orderBlocks(bars: Bar[], o: StructureOptions): { blocks: OrderBlock[]; swings: Swing[]; breaks: StructureBreak[] } {
  const sw = swings(bars, o);
  const bos = breaks(bars, sw, o);
  const atr = atrWilder(bars, o.atrPeriod);
  const blocks: OrderBlock[] = [];
  const seen = new Set<string>();
  for (const br of bos) {
    const bull = br.side === 'BULLISH';
    let j = -1;
    for (let m = br.index - 1; m >= Math.max(0, br.index - o.maxObLookback); m--) {
      const c = bars[m];
      if (bull ? c.close < c.open : c.close > c.open) { j = m; break; }
    }
    const a = atr[br.index];
    if (j < 0 || a == null || a <= 0) continue;
    const ob = bars[j];
    const move = bull ? br.close - ob.low : ob.high - br.close;
    if (move < o.minMoveAtr * a) continue;
    const key = `${br.side}:${j}`;
    if (seen.has(key)) continue;
    seen.add(key);

    let testedAt: number | null = null, brokenAt: number | null = null;
    for (let m = br.index + 1; m < bars.length; m++) {
      const c = bars[m];
      const closesBeyond = bull ? c.close < ob.low : c.close > ob.high;
      if (closesBeyond) { brokenAt = closeOf(c, o); break; }
      const touches = bull ? c.low <= ob.high : c.high >= ob.low;
      if (touches && testedAt == null) testedAt = closeOf(c, o);
    }
    blocks.push({
      side: br.side, obIndex: j, obTime: ob.timestamp, top: ob.high, bottom: ob.low, bosIndex: br.index, bosTime: br.time,
      confirmedAt: br.closedAt, swingPrice: br.swing.price, atr: a, moveAtr: move / a, testedAt, brokenAt
    });
  }
  return { blocks, swings: sw, breaks: bos };
}

/** State of a zone as of `at` (epoch ms); null if it was not yet confirmed then. */
export function zoneState(z: Pick<OrderBlock, 'confirmedAt' | 'testedAt' | 'brokenAt'>, at: number): ZoneState | null {
  if (z.confirmedAt > at) return null;
  if (z.brokenAt != null && z.brokenAt <= at) return 'BROKEN';
  if (z.testedAt != null && z.testedAt <= at) return 'TESTED';
  return 'FRESH';
}
