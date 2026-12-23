/*
 * Time Machine (user, 2026-12-21; idea from an MIT day-trading skill pack, rebuilt for Sahi data and IST sessions).
 * Before a trade: replay the rest of the session many times from the instrument's own past 5-minute bars, and run the
 * same entry time / stop / target distances on every past session. Analysis only: it never places, modifies or
 * cancels an order. A simulation from past bars is not a prediction.
 */

export interface TimeMachineRequest {
  instrumentId: number;
  /** Prices in paise. target > entry = long, target < entry = short; the stop must be on the other side. */
  entry: number;
  stop: number;
  target: number;
  /** IST "HH:MM" of the entry (09:15–15:25). Default: now during the session, else 09:20. */
  entryTime?: string;
  /** IST "HH:MM" by which the trade is closed (default 15:15). */
  until?: string;
  replays?: number;
  seed?: number;
  /** Past sessions in the pool (default 60). */
  sessions?: number;
  lots?: number;
}

export type TimeMachineOutcome = 'TARGET' | 'STOP' | 'OPEN';

export interface TimeMachineOdds {
  replays: number;
  targetFirstPct: number;
  stopFirstPct: number;
  openAtClosePct: number;
  /** Target first, or still open above the entry (long) / below it (short) at `until`. */
  greenPct: number;
  /** Mean result in R (risk = |entry − stop|), before charges. */
  avgR: number;
  /** Exit-price percentiles (paise): 5, 25, 50, 75, 95. */
  exitPercentiles: [number, number, number, number, number];
  /** Mean P&L per trade in rupees for `lots` lots after round-trip charges; null when the instrument has no lot (index). */
  avgNetRupees: number | null;
}

export interface TimeMachineHistoryDay {
  date: string;
  entry: number;
  outcome: TimeMachineOutcome;
  exit: number;
  exitTime: number;
  r: number;
}

export interface TimeMachineHistory {
  days: TimeMachineHistoryDay[];
  target: number;
  stop: number;
  open: number;
  avgR: number;
  netRupees: number | null;
}

export interface TimeMachineResult {
  instrumentId: number;
  symbol: string | null;
  direction: 'LONG' | 'SHORT';
  entry: number;
  stop: number;
  target: number;
  /** Reward-to-risk of the plan. */
  rr: number;
  /** Target-first share needed to break even (before charges): 1 / (1 + rr), in %. */
  breakEvenPct: number;
  entryTime: string;
  until: string;
  date: string;
  seed: number;
  lots: number;
  lotSize: number | null;
  chargesPreset: string;
  /** Sessions in the pool and their date range. */
  pool: { sessions: number; from: string | null; to: string | null; bars: number };
  odds: TimeMachineOdds;
  history: TimeMachineHistory;
  verdict: string;
  warnings: string[];
}
