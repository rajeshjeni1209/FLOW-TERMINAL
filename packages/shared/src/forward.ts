import type { CandleSize } from './index.js';
import type { OptionLegRef, RuleStatus, StrategyDirection } from './strategy.js';

/*
 * Stage 3 — live forward test (signal-only: no money, no orders).
 * Every live signal is logged with what was known at that moment; its outcome is filled in afterwards from real candles.
 */

/** What was recorded at the moment a live signal fired. Prices in paise. */
export interface ForwardSignalSnapshot {
  strategyName: string;
  timeframe: CandleSize;
  direction: StrategyDirection;
  /** Close of the signal candle on the signal instrument (basis for the 5/15/30-minute moves). */
  reference: number;
  /** Reference for stop/target on `levelsOn` (the premium for option legs; equals `reference` otherwise). */
  levelReference: number | null;
  /** Stop/target as the strategy computed them, on `levelsOn`. */
  levelsOn: 'SIGNAL' | 'OPTION';
  stopLoss: number | null;
  target: number | null;
  /** Latest live tick of the signal instrument at evaluation time. */
  ltp: number | null;
  tickTime: number | null;
  /** Option that would be bought (strategy's own leg, or the nearest-expiry ATM CE/PE as a shadow for index strategies). */
  option: (OptionLegRef & { ltp: number | null; shadow: boolean }) | null;
  rules: { id: string; status: RuleStatus; reason: string }[];
  invalidation: string;
}

export interface MoveAfter {
  minutes: number;
  /** Signal-instrument close at signal time + minutes (null until that minute has closed). */
  price: number | null;
  /** Favourable move from the reference: positive = in the signal's direction. Paise, and in R when a stop exists. */
  move: number | null;
  moveR: number | null;
  /** Option premium at that time, and its change from the premium at the signal. */
  premium: number | null;
  premiumChange: number | null;
}

/** Simulated outcome with the backtest's conventions (entry next candle open, stop first if both touched, square-off). */
export interface ForwardOutcome {
  updatedAt: number;
  final: boolean;
  after: MoveAfter[];
  entryTime: number | null;
  entryPrice: number | null;
  exitTime: number | null;
  exitPrice: number | null;
  exit: 'TARGET' | 'STOP' | 'SQUARE_OFF' | 'OPEN' | 'NO_ENTRY';
  /** Result per unit in paise (signal instrument) and in R. */
  points: number | null;
  resultR: number | null;
  /** Max favourable / adverse excursion after entry, in R. */
  mfeR: number | null;
  maeR: number | null;
}

export interface ForwardSignal {
  id: number;
  strategyId: number;
  instrumentId: number;
  tradeDate: string;
  candleTime: number;
  signalTime: number;
  evaluatedAt: number;
  latencyMs: number;
  direction: StrategyDirection;
  score: number;
  /** Fired while an earlier signal of the same strategy was still open (a backtest would not have taken it). */
  overlap: boolean;
  snapshot: ForwardSignalSnapshot;
  outcome: ForwardOutcome | null;
  status: 'OPEN' | 'CLOSED';
}

export type ForwardEventType =
  | 'STARTED' | 'STOPPED' | 'EVALUATED' | 'STALE' | 'MISSED_EVALUATION' | 'DUPLICATE_SIGNAL'
  | 'WS_CONNECTED' | 'WS_DISCONNECTED' | 'ERROR';

export interface ForwardEvent { id: number; time: number; tradeDate: string; type: ForwardEventType; strategyId: number | null; details: Record<string, unknown> }

export interface ForwardStatus {
  strategyId: number;
  strategyName: string;
  instrumentId: number;
  timeframe: CandleSize;
  enabled: boolean;
  running: boolean;
  lastEvaluatedAt: number | null;
  lastCandleTime: number | null;
  lastFreshness: string | null;
  signalsToday: number;
}

export interface ForwardReport {
  date: string;
  strategyId: number;
  strategyName: string;
  mode: 'LIVE' | 'REPLAY';
  signals: { total: number; counted: number; overlapping: number; duplicatesRejected: number };
  outcomes: { target: number; stop: number; squareOff: number; open: number; noEntry: number; winRate: number | null; sumR: number; avgR: number | null };
  avgMoveR: { m5: number | null; m15: number | null; m30: number | null };
  avgPremiumChange: { m5: number | null; m15: number | null; m30: number | null };
  backtest: null | {
    signals: number; matched: number; missed: string[]; extra: string[];
    /** Same-day backtest result over the same signals, in R, for comparison with the live outcomes. */
    sumR: number; avgR: number | null; note: string;
  };
  data: {
    evaluations: number; staleEvaluations: number; missedEvaluations: number;
    wsDisconnects: number; wsConnects: number; errors: number;
    latencyMs: { avg: number | null; max: number | null };
    tickAgeMs: { avg: number | null; p95: number | null };
  };
  notes: string[];
}
