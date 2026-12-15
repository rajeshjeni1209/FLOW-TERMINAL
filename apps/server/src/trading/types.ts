import type { ChargesConfig } from '@flow/shared';

/*
 * Automated trading engine — shared vocabulary. One strategy + one risk engine run in every mode;
 * only the ExecutionProvider differs. (Server-local for now; moves to @flow/shared with the UI step.)
 */

/** BACKTEST < PAPER < APPROVAL (each order confirmed by the user) < LIVE (full auto, gated). Default PAPER. */
export const TRADING_MODES = ['BACKTEST', 'PAPER', 'APPROVAL', 'LIVE'] as const;
export type TradingMode = typeof TRADING_MODES[number];

export interface RiskSettings {
  /** Starting capital for the ledger, rupees. */
  capital: number;
  /** Risk per trade, % of current equity. */
  riskPerTradePct: number;
  /** Minimum reward:risk, computed AFTER charges. */
  minRewardRisk: number;
  /** Stop new entries for the day once realised + open loss reaches this % of start-of-day equity. */
  maxDailyLossPct: number;
  maxTradesPerDay: number;
  maxOpenPositions: number;
  /** Stop for the day after this many losing trades in a row. */
  maxConsecutiveLosses: number;
  /** Peak-to-current equity drawdown that locks trading back to PAPER until the user resets it. */
  maxDrawdownPct: number;
  /** Adverse slippage assumed per side, % of price (used in sizing and simulation). */
  slippagePct: number;
  /** Intraday buying-power multiple used before a broker margin check is available. 1 = cash only (conservative). */
  leverage: number;
  /** Options trading (buying only, never selling) — off by default. */
  optionsEnabled: boolean;
  charges: ChargesConfig;
}

/** Ledger state per mode (PAPER and LIVE are tracked separately; BACKTEST is in memory). */
export interface RiskState {
  mode: TradingMode;
  tradingDate: string;            // IST YYYY-MM-DD the daily counters belong to
  startOfDayEquity: number;       // rupees
  realizedToday: number;          // rupees, net of charges
  tradesToday: number;
  consecutiveLosses: number;
  equity: number;                 // capital + all realised P&L, rupees
  peakEquity: number;
  dayStopped: string | null;      // reason the day was stopped, if any
  locked: string | null;          // drawdown lock reason (forces PAPER until reset)
  updatedAt: number;
}

export interface RuleCheck { rule: string; ok: boolean; detail: string }

export interface EntryDecision { allowed: boolean; checks: RuleCheck[] }

export interface SizingInput {
  direction: 'BUY' | 'SELL';
  /** Paise. */
  entry: number;
  stop: number;
  target: number;
  /** From the scrip master — never hardcoded. Cash equity: 1. */
  lotSize: number;
  /** Rupees available to risk on this trade (equity × riskPerTradePct). */
  riskAmount: number;
  /** Rupees available for this order (cash/margin balance). */
  availableFunds: number;
  /** Optional cap from the broker margin check (LIVE/APPROVAL). */
  maxQtyByMargin?: number;
}

export interface SizingResult {
  qty: number;
  skipped: boolean;
  reason: string;
  /** Per unit, paise: |entry − stop| + slippage (both sides). */
  riskPerUnit: number;
  estCharges: number;   // rupees, round trip at the stop (worst case)
  netRisk: number;      // rupees: qty × riskPerUnit + charges
  netReward: number;    // rupees: qty × (|target − entry| − slippage) − charges at target
  rewardRisk: number | null;
  limits: { byRisk: number; byFunds: number; byMargin: number | null };
}
