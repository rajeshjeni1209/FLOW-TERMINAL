import type { TimeMachineHistoryDay, TimeMachineOutcome } from '@flow/shared';

/*
 * Time Machine core (pure). Bars are 5-minute candles in one IST session; a "slot" is the bar's index from 09:15
 * (slot 0 = 09:15, slot 74 = 15:25). Prices are paise.
 *
 * Replays: every past bar becomes four ratios to the previous bar's close in the same session (open, high, low,
 * close). One replay starts at the entry price and, for each slot from the entry to `until`, draws a past bar from
 * the same time of day (± window slots) and scales it to the current price. The stop is checked before the target
 * (a bar touching both counts as the stop) and a bar that opens beyond a level fills at its open (gaps are not
 * forgiven). History: on every past session, enter at the close of the bar that ends at the entry time, with the
 * stop and target at the same % distances, and walk that day's real bars. No future bar is ever used.
 */

export interface SessionBar { slot: number; time: number; open: number; high: number; low: number; close: number }
export interface Session { date: string; bars: SessionBar[] }
export interface Plan { entry: number; stop: number; target: number; startSlot: number; lastSlot: number }
type Ratio = [number, number, number, number];

export const SLOT_MS = 300_000;
export const LAST_SLOT = 74;

/** Deterministic PRNG (mulberry32) so a run can be repeated with the same seed. */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Ratio pools per slot from past sessions (only bars whose previous slot exists in the same session). */
export function ratioPools(sessions: Session[]): Ratio[][] {
  const pools: Ratio[][] = Array.from({ length: LAST_SLOT + 1 }, () => []);
  for (const s of sessions) {
    const bySlot = new Map(s.bars.map(b => [b.slot, b]));
    for (const b of s.bars) {
      const prev = bySlot.get(b.slot - 1);
      if (!prev || prev.close <= 0 || b.slot > LAST_SLOT) continue;
      pools[b.slot]!.push([b.open / prev.close, b.high / prev.close, b.low / prev.close, b.close / prev.close]);
    }
  }
  return pools;
}

/** Walks one bar against the plan's levels; returns the fill when a level is hit. */
function hit(long: boolean, o: number, h: number, l: number, stop: number, target: number): { outcome: TimeMachineOutcome; fill: number } | null {
  if (long) {
    if (l <= stop) return { outcome: 'STOP', fill: Math.min(o, stop) };
    if (h >= target) return { outcome: 'TARGET', fill: Math.max(o, target) };
  } else {
    if (h >= stop) return { outcome: 'STOP', fill: Math.max(o, stop) };
    if (l <= target) return { outcome: 'TARGET', fill: Math.min(o, target) };
  }
  return null;
}

export interface ReplayResult { outcomes: Record<TimeMachineOutcome, number>; exits: number[]; outcomeOf: TimeMachineOutcome[]; missingSlots: number[] }

export function replay(pools: Ratio[][], plan: Plan, replays: number, seed: number, window = 2): ReplayResult {
  const long = plan.target > plan.entry;
  const random = rng(seed);
  const windows: Ratio[][] = [];
  const missingSlots: number[] = [];
  for (let s = plan.startSlot; s <= plan.lastSlot; s++) {
    const w: Ratio[] = [];
    for (let k = Math.max(1, s - window); k <= Math.min(LAST_SLOT, s + window); k++) w.push(...pools[k]!);
    if (!w.length) missingSlots.push(s);
    windows.push(w);
  }
  const outcomes: Record<TimeMachineOutcome, number> = { TARGET: 0, STOP: 0, OPEN: 0 };
  const exits: number[] = new Array(replays);
  const outcomeOf: TimeMachineOutcome[] = new Array(replays);
  for (let i = 0; i < replays; i++) {
    let price = plan.entry;
    let done: { outcome: TimeMachineOutcome; fill: number } | null = null;
    for (const w of windows) {
      if (!w.length) continue;
      const [ro, rh, rl, rc] = w[Math.floor(random() * w.length)]!;
      done = hit(long, price * ro, price * rh, price * rl, plan.stop, plan.target);
      if (done) break;
      price *= rc;
    }
    const outcome = done?.outcome ?? 'OPEN';
    outcomes[outcome]++;
    outcomeOf[i] = outcome;
    exits[i] = Math.round(done?.fill ?? price);
  }
  return { outcomes, exits, outcomeOf, missingSlots };
}

/** Same entry time and same % distances on every past session, walked on that day's real bars. */
export function history(sessions: Session[], plan: Plan): TimeMachineHistoryDay[] {
  const long = plan.target > plan.entry;
  const stopPct = plan.stop / plan.entry, targetPct = plan.target / plan.entry;
  const days: TimeMachineHistoryDay[] = [];
  for (const s of sessions) {
    const bySlot = new Map(s.bars.map(b => [b.slot, b]));
    const before = bySlot.get(plan.startSlot - 1);
    if (!before) continue;
    const entry = before.close, stop = entry * stopPct, target = entry * targetPct, risk = Math.abs(entry - stop);
    let exit = entry, exitTime = before.time + SLOT_MS, outcome: TimeMachineOutcome = 'OPEN', seen = false;
    for (let slot = plan.startSlot; slot <= plan.lastSlot; slot++) {
      const b = bySlot.get(slot);
      if (!b) continue;
      seen = true;
      const h = hit(long, b.open, b.high, b.low, stop, target);
      if (h) { outcome = h.outcome; exit = h.fill; exitTime = b.time; break; }
      exit = b.close; exitTime = b.time + SLOT_MS;
    }
    if (!seen) continue;
    days.push({ date: s.date, entry, outcome, exit: Math.round(exit), exitTime, r: risk > 0 ? ((long ? exit - entry : entry - exit) / risk) : 0 });
  }
  return days;
}

export function percentiles(values: number[], ps: number[]): number[] {
  const sorted = [...values].sort((a, b) => a - b);
  return ps.map(p => sorted.length ? sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(p / 100 * (sorted.length - 1))))]! : 0);
}

/** One plain line from the odds: target-first share among decided replays vs. the break-even share for this R. */
export function verdict(targetFirst: number, stopFirst: number, rr: number): string {
  const decided = targetFirst + stopFirst;
  if (!decided) return 'No replay reached the stop or the target before the exit time — the plan rarely resolves in this window.';
  const win = targetFirst / decided * 100, breakEven = 100 / (1 + rr), diff = win - breakEven;
  const base = `Target first in ${win.toFixed(1)} % of the replays that reached a level; break-even at this R is ${breakEven.toFixed(1)} %.`;
  if (Math.abs(diff) < 5) return `${Math.abs(rr - 1) < 0.15 ? 'Close to a coin flip' : 'Close to break-even'}. ${base}`;
  const side = diff > 0 ? 'the target' : 'the stop';
  return `${Math.abs(diff) < 15 ? 'Leans toward' : 'Strongly toward'} ${side}. ${base}`;
}
