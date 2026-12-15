import type { CandleSize } from './index.js';

/*
 * Strategy configuration (JSON). Prices in the config are in RUPEES and percentages in PERCENT,
 * for readability; the engine converts to paise internally. Validated server-side by a zod schema.
 */

export type RuleStatus = 'PASS' | 'FAIL' | 'NO_DATA';
export type StrategyDirection = 'BULLISH' | 'BEARISH';
export type StrategySignal = StrategyDirection | 'NEUTRAL';

interface RuleBase {
  /** Optional stable id shown in reports; defaults to `${type}#${index}`. */
  id?: string;
  /** Weight in the confirmation score (default 1). */
  weight: number;
  /** With logic SCORE, a required rule must PASS regardless of score. */
  required: boolean;
}

export type RuleConfig = RuleBase & (
  /** Close vs VWAP computed from candles (session-anchored intraday; rolling `lookback` candles on 1d). */
  | { type: 'PRICE_VS_VWAP'; condition: 'ABOVE' | 'BELOW'; bufferPercent: number; lookback: number }
  /** EMA relation. STACK_* uses fast/slow/long (default 9/20/50); others use fast vs slow. */
  | { type: 'EMA_RELATION'; relation: 'STACK_UP' | 'STACK_DOWN' | 'FAST_ABOVE_SLOW' | 'FAST_BELOW_SLOW' | 'CROSS_ABOVE' | 'CROSS_BELOW'; fast: number; slow: number; long: number }
  /** Close beyond the highest high (UP) / lowest low (DOWN) of the previous `lookback` closed candles. */
  | { type: 'BREAKOUT'; direction: 'UP' | 'DOWN'; lookback: number }
  /** Volume of the last closed candle ≥ multiplier × average of the previous `lookback` candles. */
  | { type: 'VOLUME_EXPANSION'; lookback: number; multiplier: number }
  /** Open-interest change over `lookback` candles (candles requested with oi=true). `instrumentId` reads OI from another instrument (e.g. a future). */
  | { type: 'OI_CHANGE'; condition: 'INCREASE' | 'DECREASE'; minPercent: number; lookback: number; instrumentId?: number }
  /** Live-only: (bid − ask) / (bid + ask) from the order-flow snapshot. BID_HEAVY ≥ threshold, ASK_HEAVY ≤ −threshold. */
    /**
   * Candle pattern on the last closed candle. HAMMER: lower wick ≥ wickRatio × body, close in the top (1 − closePosition) of the
   * range, at a fresh low (low ≤ lowest low of the previous trendLookback candles). SHOOTING_STAR mirrors it at a fresh high.
   * minRangePct filters tiny candles. source OPTION reads the option premium candles instead of the signal instrument.
   */
  | { type: 'CANDLE_PATTERN'; pattern: 'HAMMER' | 'SHOOTING_STAR'; wickRatio: number; closePosition: number; minRangePct: number; trendLookback: number; source: 'SIGNAL' | 'OPTION' }
  /**
   * Index vs premium (OPTIONS strategies). DIVERGENCE: the signal instrument makes a fresh extreme AGAINST the option being bought
   * (new low for CE, new high for PE) while its premium does NOT make a new low. HOLDS: the premium lows of the last `recent` candles all stay above
   * the lowest premium low of the `lookback` candles before them (premium confirms a higher-low setup).
   */
  | { type: 'PREMIUM_DIVERGENCE'; lookback: number; mode: 'DIVERGENCE' | 'HOLDS'; recent: number }
  /**
   * Swing rejection with confirmation (price action). HAMMER: within the last `confirmWithin` candles there is a hammer
   * (wick/close geometry as CANDLE_PATTERN) whose low is a HIGHER LOW — above the lowest low of the `swingLookback` candles
   * before it, that swing low being at least `minSwingAge` candles older, and within `maxDistancePct` of it — not broken
   * since, and THIS candle is the first to close above the hammer's high. SHOOTING_STAR mirrors it (lower high, close below its low).
   */
  | { type: 'SWING_REJECTION'; pattern: 'HAMMER' | 'SHOOTING_STAR'; swingLookback: number; minSwingAge: number; maxDistancePct: number; wickRatio: number; closePosition: number; minRangePct: number; confirmWithin: number }
  /** Higher-timeframe trend from CLOSED 15m candles: UP = EMA fast > EMA slow and close > EMA fast (DOWN mirrors). */
  | { type: 'HTF_TREND'; direction: 'UP' | 'DOWN'; fast: number; slow: number }
  /**
   * Price returns to a FRESH order block on this candle. Bullish OB = the last bearish candle before an impulse that rises
   * ≥ impulseAtr × ATR(atrPeriod) above its high within impulseCandles candles; fresh = untouched since the impulse.
   * The candle must trade into the zone and close back above its low. Bearish mirrors. Reports the zone edge as `level`.
   */
  | { type: 'ORDER_BLOCK'; side: 'BULLISH' | 'BEARISH'; lookback: number; impulseAtr: number; impulseCandles: number; atrPeriod: number }
  /** Within the last `within` closed candles: a liquidity sweep (wick beyond the prior swing, close back inside) or a break of structure (close beyond the opposite swing). */
  | { type: 'SWEEP_OR_BOS'; side: 'BULLISH' | 'BEARISH'; swingLookback: number; within: number }
  /** Market breadth (share of universe stocks up vs previous close) and sector breadth agree with the side. */
  | { type: 'BREADTH'; side: 'BULLISH' | 'BEARISH'; minMarketPct: number; minSectorPct: number; minSectorMembers: number }
  /** Live-only: best bid/ask spread ≤ maxSpreadPct of price (needs DEPTH). Not checkable in backtests (no historical book). */
  | { type: 'SPREAD'; maxSpreadPct: number }
  /** Volume build-up: average volume of the last `recent` candles ≥ multiplier × average of the `lookback` candles before them. */
  | { type: 'VOLUME_BUILDUP'; recent: number; lookback: number; multiplier: number; source: 'SIGNAL' | 'OPTION' }
  /** RSI (Wilder) of closes on the last closed candle: BELOW passes when RSI < value, ABOVE when RSI > value. */
  | { type: 'RSI'; period: number; condition: 'BELOW' | 'ABOVE'; value: number }
  /** Close of the last closed candle above / below its simple or exponential moving average. */
  | { type: 'PRICE_VS_MA'; ma: 'SMA' | 'EMA'; period: number; condition: 'ABOVE' | 'BELOW' }
| { type: 'BID_ASK_IMBALANCE'; condition: 'BID_HEAVY' | 'ASK_HEAVY'; threshold: number }
);
export type RuleType = RuleConfig['type'];

/**
 * Stop loss. PERCENT / POINTS (rupees) from the reference price. STRUCTURE: just beyond the level reported by the
 * passing setup rule (e.g. the hammer low for CE, the shooting-star high for PE, or the premium low for option legs);
 * `value` is an extra buffer in percent of that level (0 allowed).
 */
export interface PriceLevelConfig { type: 'PERCENT' | 'POINTS' | 'STRUCTURE'; value: number }

/**
 * Trade management (simulated in backtests; reported live). breakevenAtR: move the stop to entry once price has gone
 * +N × initial risk. trailAfterR / trailR: once +N R is reached, trail the stop trailR × risk behind the best price.
 */
export interface ManagementConfig { breakevenAtR?: number; trailAfterR?: number; trailR?: number }
export interface TargetConfig { type: 'PERCENT' | 'POINTS' | 'R_MULTIPLE'; value: number }

export interface StrategyConfig {
  schemaVersion: 1;
  name: string;
  description?: string;
  instrument: {
    /** Instrument whose candles/ticks drive the signal (index, stock, future…). From the scrip master. */
    underlyingId: number;
    /** What would be traded on a signal. Strikes are resolved later from the option chain — never hardcoded. */
    trade: { segment: 'EQUITY' | 'FUTURES' | 'OPTIONS'; optionType?: 'CE' | 'PE'; strike?: 'ATM' | 'ITM' | 'OTM'; strikeOffset?: number };
  };
  timeframe: CandleSize;
  direction: StrategyDirection;
  entry: { logic: 'ALL' | 'SCORE'; minScore: number; rules: RuleConfig[] };
  exit: { rules: RuleConfig[] };
  stopLoss: PriceLevelConfig;
  target: TargetConfig;
  management?: ManagementConfig;
  maxTradesPerDay: number;
  /** IST "HH:MM". New entries only in [start, end); positions squared off at squareOff. */
  timeWindow: { start: string; end: string; squareOff: string };
  risk: { mode: 'AMOUNT'; value: number } | { mode: 'PERCENT_OF_CAPITAL'; value: number; capital: number };
}

export interface RuleResult {
  id: string;
  type: RuleType;
  label: string;
  status: RuleStatus;
  reason: string;
  /** Observed value (paise for prices, ratio/percent otherwise as described in `reason`). */
  value: number | null;
  threshold: number | null;
  weight: number;
  required: boolean;
  /** What would invalidate this rule once it passes. */
  invalidation?: string;
  /** A price level the rule identified (e.g. hammer low), used by STRUCTURE stops; paise, on `levelOn`. */
  level?: number;
  levelOn?: 'SIGNAL' | 'OPTION';
}

export type FreshnessStatus = 'FRESH' | 'STALE' | 'INCOMPLETE';

export interface StrategyEvaluation {
  strategyId: number | null;
  strategyName: string;
  instrumentId: number;
  timeframe: CandleSize;
  direction: StrategyDirection;
  mode: 'LIVE' | 'HISTORICAL';
  signal: StrategySignal;
  /** Weighted % of entry rules that PASS (0–100). */
  score: number;
  logic: 'ALL' | 'SCORE';
  minScore: number;
  rules: RuleResult[];
  exit: { triggered: boolean; rules: RuleResult[] };
  evaluatedAt: number;
  /** Open time of the last CLOSED candle used (Sahi candle timestamps are open times). */
  candleTime: number | null;
  candleCloseTime: number | null;
  /** Close of that candle on the signal instrument (even when levels are on the option premium). */
  signalClose: number | null;
  freshness: { status: FreshnessStatus; reasons: string[]; lastTickTime: number | null; candlesAvailable: number; candlesRequired: number };
  window: { inWindow: boolean; start: string; end: string; squareOff: string; afterSquareOff: boolean };
  /** Why the signal is NEUTRAL even though rules may pass (stale, outside window, trade limit…). */
  blockedBy: string[];
  /** Option contract resolved for this evaluation (OPTIONS strategies with option data), else null. */
  option: OptionLegRef | null;
  /** Instrument the levels refer to: the option premium (bought) when an option leg is present, else the signal instrument. */
  levelsOn: 'SIGNAL' | 'OPTION';
  /** Reference/stop/target in paise on `levelsOn`. */
  levels: { reference: number; stopLoss: number; target: number } | null;
  invalidation: string;
}

/** An option contract chosen at evaluation time (nearest expiry, strike by ATM/offset from the chain or scrip master). */
export interface OptionLegRef { instrumentId: number; symbol: string | null; optionType: 'CE' | 'PE'; expiry: string | null; strike: number | null }
