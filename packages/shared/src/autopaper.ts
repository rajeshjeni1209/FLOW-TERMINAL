/*
 * Auto PAPER engine (Stage 5 step 3): the user's S/R setup traded automatically on live Sahi data with paper fills only.
 * Prices in paise, money in rupees. No real order can be placed by this feature.
 */

export interface AutoPaperSettings {
  enabled: boolean;
  /** Underlying (index / stock) instrument IDs chosen by the user — never hardcoded. */
  underlyings: number[];
  lots: number;
  maxTradesPerDay: number;
  /** Rupees; no new entry once today's net P&L is at or below −maxDailyLoss. */
  maxDailyLoss: number;
  /** No new entry today after this many losing trades in a row. */
  stopAfterLosses: number;
  /** Adverse slippage per fill, percent of the option price. */
  slippagePct: number;
  /** Entry window on the confirmation candle's close, IST "HH:MM". */
  windowStart: string;
  windowEnd: string;
  /** Time exit, IST "HH:MM". */
  exitTime: string;
  /** One-day override (e.g. "full day today"): applies only on `date`, then the normal settings return by themselves. */
  dayOverride: { date: string; windowEnd: string; maxTradesPerDay: number } | null;
}

/** A support / resistance band known at the open (paise). */
export interface SrBand { name: string; lo: number; hi: number }

/** Pin (wick rejection at a band) + confirmation candle, detected on CLOSED 5-minute candles. */
export interface WickSetup {
  side: 'CE' | 'PE';
  band: SrBand;
  /** Open times of the pin and the confirmation candle. */
  pinTime: number;
  confirmTime: number;
  /** Close of the confirmation candle = when the setup became known. */
  decisionAt: number;
  /** Underlying stop (beyond the wick) and target (edge of the next band beyond 1R; null = none). */
  stop: number;
  target: number | null;
  /** Confirmation candle close. */
  ref: number;
}

export type AutoPaperExit = 'TARGET' | 'STOP' | 'TIME' | 'DAY_END';

export interface AutoPaperTrade {
  id: number;
  underlyingId: number;
  underlyingName: string;
  tradeDate: string;
  side: 'CE' | 'PE';
  optionId: number;
  optionSymbol: string | null;
  strike: number;
  expiry: string;
  lots: number;
  lotSize: number;
  qty: number;
  entryAt: number;
  entryPrice: number;
  indexEntry: number;
  stop: number;
  target: number;
  band: string;
  status: 'OPEN' | 'CLOSED';
  exitAt: number | null;
  exitPrice: number | null;
  indexExit: number | null;
  exitReason: AutoPaperExit | null;
  gross: number | null;
  charges: number | null;
  net: number | null;
}

export interface AutoPaperEvent { id: number; at: number; tradeDate: string; underlyingId: number | null; type: string; message: string }

export interface AutoPaperUnderlying {
  underlyingId: number;
  name: string;
  lastPrice: number | null;
  stale: boolean;
  bands: SrBand[];
  /** Close time of the last closed 5-minute candle evaluated. */
  lastEvaluated: number | null;
  setupsToday: WickSetup[];
  note: string | null;
}

export interface AutoPaperSummary {
  trades: number; wins: number; winRate: number | null; profitFactor: number | null;
  net: number; expectancy: number | null; maxDrawdown: number; paperDays: number;
}

/** Live view of the setup for one underlying (any index / stock), for the paper terminal. Analytical only — never an order. */
export interface SetupLive {
  underlyingId: number;
  bands: SrBand[];
  /** Setups today (from the window start to 15:00), each flagged whether it is inside the configured entry window. */
  setups: (WickSetup & { inWindow: boolean })[];
  /** The last closed candle is a valid pin; the next candle decides (confirmation). */
  pending: { side: 'CE' | 'PE'; band: SrBand; stop: number; pinTime: number; decidesAt: number } | null;
  nearestSupport: SrBand | null;
  nearestResistance: SrBand | null;
  lastPrice: number | null;
  lastClosed: number | null;
  fresh: boolean;
  window: { start: string; end: string };
  note: string | null;
}

export interface AutoPaperStatus {
  mode: 'PAPER';
  realOrders: false;
  settings: AutoPaperSettings;
  session: boolean;
  running: boolean;
  today: { date: string; trades: number; net: number; lossStreak: number; blocked: string | null };
  underlyings: AutoPaperUnderlying[];
  open: (AutoPaperTrade & { ltp: number | null; unrealised: number | null })[];
  summary: AutoPaperSummary;
  gates: { open: boolean; checks: { rule: string; ok: boolean; detail: string }[] };
  rules: string[];
}
