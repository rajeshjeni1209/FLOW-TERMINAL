/** A tick whose exchange trade time is older than this is stale; stale data disables signals. */
export const STALE_TICK_MS = 15_000;

/** Sahi sizes plus 2m, which the server derives from real 1m candles (Sahi has no 2m). */
export const CANDLE_SIZES = ['1m', '2m', '3m', '5m', '15m', '30m', '1h', '1d'] as const;
export type CandleSize = typeof CANDLE_SIZES[number];

export const STREAM_MODES = ['LTP', 'QUOTE', 'DEPTH'] as const;
export type StreamMode = typeof STREAM_MODES[number];

export function isCandleSize(value: unknown): value is CandleSize {
  return typeof value === 'string' && (CANDLE_SIZES as readonly string[]).includes(value);
}

export function isStreamMode(value: unknown): value is StreamMode {
  return typeof value === 'string' && (STREAM_MODES as readonly string[]).includes(value);
}

const IST_OFFSET_MS = 5.5 * 3600_000;

/** Regular NSE/BSE equity session, 09:15–15:30 IST, Mon–Fri. Exchange holidays are NOT known here. */
export function isRegularSession(now = Date.now()): boolean {
  const ist = new Date(now + IST_OFFSET_MS);
  const day = ist.getUTCDay();
  const minutes = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  return day !== 0 && day !== 6 && minutes >= 9 * 60 + 15 && minutes < 15 * 60 + 30;
}

/**
 * Single stale rule shared by server and UI. Uses the exchange trade time. When the feed omits it
 * (indices do), the receive time is used — but only inside the regular session, because Sahi sends a
 * snapshot tick on subscribe even when the market is closed, and that must not look live.
 */
export function isTickStale(tick: { lastTradeTime: number | null; receivedAt?: number } | null | undefined, now = Date.now()): boolean {
  if (!tick) return true;
  if (tick.lastTradeTime != null) return now - tick.lastTradeTime > STALE_TICK_MS;
  return tick.receivedAt == null || now - tick.receivedAt > STALE_TICK_MS || !isRegularSession(now);
}

export interface Instrument {
  id: number;
  isin: string | null;
  symbol: string | null;
  companyName: string | null;
  series: string | null;
  underlyingSymbol: string | null;
  exchange: string | null;
  segment: string | null;
  token: number | null;
  instrumentType: string | null;
  optionType: string | null;
  expiryDate: string | null;
  strikePrice: number | null;
  lotSize: number | null;
  tickSize: number | null;
  freezeQuantity: number | null;
  pricePrecision: number | null;
  priceMultiplier: number | null;
}

/** Subset of the scrip master returned by search, lookup and watchlists. */
export interface InstrumentSummary {
  id: number;
  symbol: string | null;
  companyName: string | null;
  exchange: string | null;
  segment: string | null;
  instrumentType: string | null;
  optionType: string | null;
  expiryDate: string | null;
  strikePrice: number | null;
  lotSize: number | null;
}

export interface LiveTick {
  instrumentId: number;
  exchangeSegment: number;
  instrumentType: number;
  lastTradePricePaise: number;
  lastTradeTime: number | null;
  receivedAt: number;
  stale: boolean;
  quote?: MarketQuote;
}

export interface DepthLevel { price: number; qty: number; numOrders: number }
export interface MarketQuote {
  lastTradePrice: number; lastTradeTime: number | null; lastTradeQty: number;
  volumeToday: number; averagePrice: number; openPrice: number; highPrice: number; lowPrice: number;
  prevClosePrice: number; dprUpper: number; dprLower: number; yearlyHigh: number; yearlyLow: number;
  prevOpenInterest: number | null; openInterest: number | null;
  totalBuyQty: number; totalSellQty: number;
  bestBuys?: DepthLevel[]; bestSells?: DepthLevel[];
}

export interface Candle { timestamp: number; open: number; high: number; low: number; close: number; volume: number; openInterest?: number }
export interface OptionLeg {
  instrumentId: number; lastTradePrice: number; lastTradeTime: number | null;
  averagePrice: number; volumeToday: number; openInterest: number | null; prevOpenInterest: number | null;
  prevClosePrice: number; topBidPrice: number | null; topBidQty: number | null;
  topAskPrice: number | null; topAskQty: number | null; impliedVolatility: number | null;
  greeks: { delta: number; gamma: number; theta: number; vega: number } | null;
}
export interface OptionStrike { strike: number; ce: OptionLeg | null; pe: OptionLeg | null }
export interface OptionChain { underlyingId: number; expiry: string; lastPrice: number | null; strikes: OptionStrike[] }

export interface OrderFlowSnapshot {
  instrumentId: number;
  receivedAt: number;
  stale: boolean;
  bidQty: number;
  askQty: number;
  bidAskImbalance: number | null;
  topBidQty: number;
  topAskQty: number;
  totalVolumeToday: number;
  lastTradeQty: number;
  estimatedCvd: number;
  cvdLabel: 'ESTIMATED';
  footprintAvailable: false;
}

export interface GatewayStatus {
  provider: 'Sahi';
  connected: boolean;
  authenticated: boolean;
  subscribedInstrumentIds: number[];
  lastError: string | null;
}

export type GatewayMessage =
  | { type: 'tick'; tick: LiveTick }
  | { type: 'orderflow'; snapshot: OrderFlowSnapshot }
  | { type: 'status'; status: GatewayStatus }
  | { type: 'marketflow'; frame: import('./marketflow.js').MarketFlowFrame; lastTradeAt: number | null };

export type SignalDirection = 'BULLISH' | 'BEARISH' | 'NEUTRAL';
export interface SignalResult {
  instrumentId: number;
  direction: SignalDirection;
  score: number;
  reasons: string[];
  invalidation: string;
  candleCount: number;
  vwap?: number; ema9?: number; ema20?: number; ema50?: number;
}

export interface BacktestTrade { entryTime: number; entryPrice: number; exitTime: number; exitPrice: number; pnl: number }
export interface BacktestResult {
  instrumentId: number;
  size: string;
  candleCount: number;
  trades: BacktestTrade[];
  grossReturnPaise: number;
  maxDrawdownPaise: number;
  winRate: number | null;
  equity: number[];
  openPosition: boolean;
  warning: string;
}

export interface PaperPosition { instrumentId: number; symbol: string | null; quantity: number; averagePricePaise: number; updatedAt: number }
export interface PaperOrder { id: number; instrumentId: number; symbol: string | null; side: 'BUY' | 'SELL'; quantity: number; pricePaise: number; status: string; createdAt: number }
export interface PaperAccount { cashPaise: number; startingCashPaise: number; positions: PaperPosition[]; orders: PaperOrder[] }
export interface JournalEntry { id: number; instrumentId: number; symbol: string | null; thesis: string; action: string; createdAt: number }

const IST_MS = 5.5 * 3600_000;
/** Minutes since 00:00 IST. */
export const istMinutes = (ms: number) => { const d = new Date(ms + IST_MS); return d.getUTCHours() * 60 + d.getUTCMinutes(); };
/** IST calendar day key "YYYY-MM-DD". */
export const istDayKey = (ms: number) => new Date(ms + IST_MS).toISOString().slice(0, 10);
/** Epoch ms of the given IST "HH:MM" on the IST day containing `ms`. */
export const istTimeOnDay = (ms: number, hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return Date.parse(`${istDayKey(ms)}T00:00:00Z`) - IST_MS + (h * 60 + m) * 60_000;
};

export * from './strategy.js';
export * from './backtest.js';
export * from './forward.js';
export * from './marketflow.js';
export * from './heatmap.js';
export * from './structure.js';
export * from './levels.js';
export * from './practice.js';
export * from './candleflow.js';
export * from './autopaper.js';
export * from './straddle.js';
export * from './breakoi.js';
export * from './timemachine.js';
export * from './capture.js';
