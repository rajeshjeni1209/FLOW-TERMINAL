/*
 * Order flow inside each candle, built LIVE from the Sahi QUOTE/DEPTH stream (no history exists for this data).
 * Buy/sell volume is an ESTIMATE (tick rule: traded volume signed by the price direction); book quantities are the
 * broker's visible levels, not the full exchange order book. Prices in paise.
 */
export interface BookLevelSeen { price: number; qty: number; at: number }

export interface CandleFlow {
  /** Candle open time (epoch ms, aligned to IST minutes / 5-minute buckets from 09:15). */
  time: number;
  open: number; high: number; low: number; close: number;
  /** Traded volume in the candle (from volume_today differences). */
  volume: number;
  /** ESTIMATED buy / sell volume (tick rule). */
  buyEst: number; sellEst: number; delta: number;
  ticks: number;
  /** Visible book at the candle's last tick: summed bid / ask quantity over the levels, and the imbalance (−1…+1). */
  bidTotal: number; askTotal: number; imbalance: number | null;
  /** Largest single visible bid / ask level seen during the candle. */
  bigBid: BookLevelSeen | null; bigAsk: BookLevelSeen | null;
  /** True when depth levels (DEPTH mode) were seen; otherwise book totals come from the quote's total buy/sell qty. */
  depth: boolean;
}

export interface CandleFlowResponse { instrumentId: number; size: '1m' | '5m'; since: number | null; candles: CandleFlow[]; note: string }
