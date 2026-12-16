import { istMinutes, type LevelBar, type LevelKind, type LevelSignal, type PriceLevel } from '@flow/shared';

/*
 * Pure support / resistance helpers (paise). No look-ahead: levels come from the previous session and the opening
 * range; events are evaluated on CLOSED 5-minute candles in order.
 * Research note (DEVELOPMENT_STATUS.md, 2026-12-16): these events alone were not profitable for option buying in
 * 2025 H2 / 2026 (PF 0.67–0.79). They are shown as context for the user's own decisions, never as orders.
 */

const FIVE_MIN = 300_000;
const hhmm = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));

/** Sahi fills exchange holidays with O=H=L=C = previous close (vol 0): such daily candles are not sessions (rule 8). */
export function dropFilledDays<T extends LevelBar>(daily: T[]): T[] {
  return daily.filter((d, i) => !(i > 0 && d.open === d.high && d.high === d.low && d.low === d.close && d.close === daily[i - 1].close));
}

/** Opening range = high/low of the 5-minute candles opening 09:15, 09:20 and 09:25 IST; null until all three are closed. */
export function openingRange(bars: LevelBar[]): { high: number; low: number } | null {
  const first = bars.filter(b => { const m = istMinutes(b.timestamp); return m >= 555 && m < 570; });
  if (first.length < 3) return null;
  return { high: Math.max(...first.map(b => b.high)), low: Math.min(...first.map(b => b.low)) };
}

/**
 * Levels for a session. Round numbers use `roundStep` (10 × the option strike step from the scrip master; null = none)
 * within `span` of the reference range. Sorted by price, duplicates within 1 paise merged (first label kept).
 */
export function sessionLevels(prev: { high: number; low: number; close: number }, opening: { high: number; low: number } | null,
  roundStep: number | null, span: { low: number; high: number }): PriceLevel[] {
  const p = Math.round((prev.high + prev.low + prev.close) / 3), r = prev.high - prev.low;
  const out: PriceLevel[] = [
    { kind: 'PDH', label: 'Prev day high', price: prev.high }, { kind: 'PDL', label: 'Prev day low', price: prev.low },
    { kind: 'PDC', label: 'Prev day close', price: prev.close },
    { kind: 'P', label: 'Pivot', price: p }, { kind: 'R1', label: 'R1', price: 2 * p - prev.low }, { kind: 'S1', label: 'S1', price: 2 * p - prev.high },
    { kind: 'R2', label: 'R2', price: p + r }, { kind: 'S2', label: 'S2', price: p - r }
  ];
  if (opening) out.push({ kind: 'ORH', label: 'Opening range high', price: opening.high }, { kind: 'ORL', label: 'Opening range low', price: opening.low });
  if (roundStep && roundStep > 0) {
    const lo = Math.min(span.low, prev.low) - roundStep, hi = Math.max(span.high, prev.high) + roundStep;
    for (let x = Math.ceil(lo / roundStep) * roundStep; x <= hi; x += roundStep) out.push({ kind: 'ROUND', label: 'Round number', price: x });
  }
  const sorted = out.sort((a, b) => a.price - b.price);
  return sorted.filter((l, i) => i === 0 || Math.abs(l.price - sorted[i - 1].price) > 1);
}

/**
 * Breakout / rejection events on CLOSED 5-minute candles of one session (ascending, open times).
 *  BREAKOUT: the close crosses a level that the previous close was on the other side of.
 *  REJECTION: the candle trades through a level and closes back on the original side, in the direction of the candle.
 * Opening-range levels count only from the 09:30 candle. At most one event per candle (breakout first, then rejection).
 * In-window events are numbered; those beyond `maxPerDay` are flagged `overLimit`.
 */
export function levelSignals(bars: LevelBar[], levels: PriceLevel[], window = { start: '09:30', end: '11:00', maxPerDay: 2 }): LevelSignal[] {
  const out: LevelSignal[] = []; const ws = hhmm(window.start), we = hhmm(window.end); let seq = 0;
  for (let i = 1; i < bars.length; i++) {
    const b = bars[i], p = bars[i - 1];
    const usable = levels.filter(l => (l.kind !== 'ORH' && l.kind !== 'ORL') || istMinutes(b.timestamp) >= 570);
    const pick = (cands: PriceLevel[], up: boolean) => cands.length ? cands.reduce((a, l) => (up ? l.price > a.price : l.price < a.price) ? l : a) : null;
    const brkUp = pick(usable.filter(l => p.close <= l.price && b.close > l.price), true);
    const brkDn = pick(usable.filter(l => p.close >= l.price && b.close < l.price), false);
    let ev: { side: LevelSignal['side']; type: LevelSignal['type']; level: PriceLevel } | null = null;
    if (brkUp && !brkDn) ev = { side: 'BULLISH', type: 'BREAKOUT', level: brkUp };
    else if (brkDn && !brkUp) ev = { side: 'BEARISH', type: 'BREAKOUT', level: brkDn };
    else if (!brkUp && !brkDn) {
      const sup = pick(usable.filter(l => b.low <= l.price && b.close > l.price && b.close > b.open), true);
      const res = pick(usable.filter(l => b.high >= l.price && b.close < l.price && b.close < b.open), false);
      if (sup && !res) ev = { side: 'BULLISH', type: 'REJECTION', level: sup };
      else if (res && !sup) ev = { side: 'BEARISH', type: 'REJECTION', level: res };
    }
    if (!ev) continue;
    const time = b.timestamp + FIVE_MIN; const m = istMinutes(time); const inWindow = m >= ws && m <= we;
    if (inWindow) seq++;
    out.push({ candleTime: b.timestamp, time, side: ev.side, type: ev.type, level: ev.level.kind as LevelKind, levelPrice: ev.level.price, close: b.close,
      inWindow, seq: inWindow ? seq : null, overLimit: inWindow && seq > window.maxPerDay });
  }
  return out;
}

/** Nearest support (below) and resistance (above) to a price. */
export function nearestLevels(levels: PriceLevel[], price: number): { support: PriceLevel | null; resistance: PriceLevel | null } {
  const below = levels.filter(l => l.price < price), above = levels.filter(l => l.price > price);
  return { support: below.at(-1) ?? null, resistance: above[0] ?? null };
}

export interface SwingPoint { price: number; time: number; side: 'HIGH' | 'LOW'; daily: boolean }

/**
 * Swing highs / lows (fractals): a bar whose high (low) is the highest (lowest) of the `k` bars on each side.
 * A swing at bar i is only known once bar i + k has closed, so callers must pass bars that are all closed before the
 * moment the levels are used (no look-ahead). Equal highs keep the first bar only.
 */
export function swingPoints(bars: LevelBar[], k: number, daily = false): SwingPoint[] {
  const out: SwingPoint[] = [];
  for (let i = k; i < bars.length - k; i++) {
    const b = bars[i]; let hi = true, lo = true;
    for (let j = i - k; j <= i + k && (hi || lo); j++) {
      if (j === i) continue;
      const o = bars[j];
      if (j < i ? o.high >= b.high : o.high > b.high) hi = false;
      if (j < i ? o.low <= b.low : o.low < b.low) lo = false;
    }
    if (hi) out.push({ price: b.high, time: b.timestamp, side: 'HIGH', daily });
    if (lo) out.push({ price: b.low, time: b.timestamp, side: 'LOW', daily });
  }
  return out;
}

/**
 * Price-action support / resistance zones: swing points whose prices lie within `tolerance` (paise) of each other are
 * merged into one zone (low…high of the swings, price = their average). Strength = touches + 2 per daily swing
 * + 1 when the zone was both a swing high and a swing low (role reversal). A zone needs at least 2 touches or a daily
 * swing. Keeps the `perSide` STRONGEST zones below and above `reference` within `maxDistance` (paise; ties → nearer).
 */
export function swingZones(points: SwingPoint[], reference: number, tolerance: number, perSide = 4, maxDistance = Infinity): PriceLevel[] {
  const sorted = [...points].sort((a, b) => a.price - b.price);
  const groups: SwingPoint[][] = [];
  for (const p of sorted) {
    const g = groups.at(-1);
    if (g && p.price - g[0].price <= 2 * tolerance) g.push(p); else groups.push([p]);
  }
  const zones: PriceLevel[] = [];
  for (const g of groups) {
    const highs = g.filter(p => p.side === 'HIGH').length, lows = g.length - highs, daily = g.some(p => p.daily);
    if (g.length < 2 && !daily) continue;
    const price = Math.round(g.reduce((s, p) => s + p.price, 0) / g.length);
    const strength = g.length + 2 * g.filter(p => p.daily).length + (highs && lows ? 1 : 0);
    const zone = { low: g[0].price, high: g.at(-1)!.price, touches: g.length, swingHighs: highs, swingLows: lows, daily, lastTouch: Math.max(...g.map(p => p.time)), strength };
    zones.push({ kind: 'ZONE', label: `S/R zone · ${g.length} touch${g.length > 1 ? 'es' : ''}${daily ? ' · daily' : ''}${highs && lows ? ' · flip' : ''}`, price, zone });
  }
  const rank = (a: PriceLevel, b: PriceLevel) => b.zone!.strength - a.zone!.strength || Math.abs(a.price - reference) - Math.abs(b.price - reference);
  const near = zones.filter(z => Math.abs(z.price - reference) <= maxDistance);
  const below = near.filter(z => z.price <= reference).sort(rank).slice(0, perSide);
  const above = near.filter(z => z.price > reference).sort(rank).slice(0, perSide);
  return [...below, ...above].sort((a, b) => a.price - b.price);
}

/** Zone tolerance: a tenth of the median daily range (min 0.05 % of the reference), so it scales with any instrument. */
export function zoneTolerance(daily: LevelBar[], reference: number): number {
  const ranges = daily.slice(-20).map(d => d.high - d.low).filter(r => r > 0).sort((a, b) => a - b);
  const median = ranges.length ? ranges[Math.floor(ranges.length / 2)] : 0;
  return Math.max(Math.round(median / 10), Math.round(reference * 0.0005));
}

/**
 * Zones known at the open of `tradeDate`: swings on 15-minute candles of earlier sessions (k = 5, i.e. the extreme of
 * 2¾ hours) and on daily candles before that day (k = 2), within 3 median daily ranges of the reference. Today's candles are never used, so the zones and the events on them have no look-ahead.
 */
export function sessionZones(bars15: LevelBar[], daily: LevelBar[], tradeDate: string, reference: number, istDay: (ms: number) => string): PriceLevel[] {
  const intraday = bars15.filter(b => istDay(b.timestamp) < tradeDate);
  const days = daily.filter(d => istDay(d.timestamp) < tradeDate);
  const points = [...swingPoints(intraday, 5), ...swingPoints(days, 2, true)];
  const tol = zoneTolerance(days, reference);
  return swingZones(points, reference, tol, 4, tol * 30);
}
