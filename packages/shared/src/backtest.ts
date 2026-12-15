import type { RuleStatus, StrategyConfig } from './strategy.js';

/**
 * Transaction-cost model. Percentages are percent of turnover (price × quantity) on the stated side.
 * Defaults are approximations of Indian statutory charges + a flat broker fee — UNVERIFIED, user-editable.
 */
export interface ChargesConfig {
  preset: 'FUTURES' | 'OPTIONS' | 'EQUITY_INTRADAY' | 'CUSTOM' | 'NONE';
  brokeragePerOrder: number;   // ₹ per executed order (entry and exit are one order each)
  /** Optional: brokerage is the LOWER of brokeragePerOrder and this percent of the order turnover (e.g. "₹20 or 0.03%"). */
  brokerageCapPct?: number;
  sttSellPct: number;          // Securities Transaction Tax, sell side
  exchangeTxnPct: number;      // exchange transaction charge, both sides
  sebiPerCrore: number;        // SEBI turnover fee, ₹ per ₹1 crore, both sides
  stampBuyPct: number;         // stamp duty, buy side
  gstPct: number;              // GST on brokerage + exchange + SEBI fees
}

export interface BacktestSettings {
  /** Inclusive IST dates "YYYY-MM-DD". Today is never included (only completed sessions). */
  from: string;
  to: string;
  /** Adverse slippage per fill, percent of price. */
  slippagePct: number;
  charges: ChargesConfig;
  /** RISK: quantity = floor(strategy risk ÷ stop distance) rounded down to lotSize. FIXED: fixedQuantity units. */
  sizing: { mode: 'RISK'; lotSize: number } | { mode: 'FIXED'; quantity: number };
}

/** BREAKEVEN / TRAIL: stopped out after the stop was moved by trade management. */
export type ExitReason = 'STOP' | 'BREAKEVEN' | 'TRAIL' | 'TARGET' | 'EXIT_RULE' | 'SQUARE_OFF' | 'END_OF_DATA';

export interface SimTrade {
  entryTime: number;          // fill time = open time of the candle after the signal
  signalTime: number;         // close time of the signal candle
  entryPrice: number;         // paise, after slippage
  exitTime: number;
  exitPrice: number;          // paise, after slippage
  quantity: number;
  direction: 'BULLISH' | 'BEARISH';
  exitReason: ExitReason;
  stopLoss: number;
  target: number;
  points: number;             // per unit, paise, before charges
  grossPnl: number;           // rupees
  charges: number;            // rupees
  netPnl: number;             // rupees
  rMultiple: number | null;   // net P&L ÷ planned risk
  score: number;
  rulesAtEntry: { id: string; status: RuleStatus }[];
  /** Option contract traded (premium simulation), when applicable. */
  instrumentId?: number;
  instrumentSymbol?: string | null;
}

export interface BucketStat { key: string; trades: number; wins: number; netPnl: number }

export interface BacktestSummary {
  trades: number; wins: number; losses: number; winRate: number | null;
  grossPnl: number; charges: number; netPnl: number;
  profitFactor: number | null;
  avgWin: number | null; avgLoss: number | null; expectancy: number | null; avgR: number | null;
  /** Peak-to-trough on the closed-trade equity curve, rupees (negative). */
  maxDrawdown: number;
  maxConsecutiveLosses: number;
}

export interface StrategyBacktestResult {
  id: number | null;
  strategyId: number | null;
  strategyName: string;
  instrumentId: number;
  timeframe: StrategyConfig['timeframe'];
  settings: BacktestSettings;
  createdAt: number;
  data: { candles: number; firstCandle: number | null; lastCandle: number | null; sessions: number; source: string };
  summary: BacktestSummary;
  trades: SimTrade[];
  equity: { time: number; equity: number }[];
  byDay: BucketStat[];
  byTimeOfDay: BucketStat[];
  byWeekday: BucketStat[];
  byMonth: BucketStat[];
  signalsBlocked: Record<string, number>;
  warnings: string[];
}
