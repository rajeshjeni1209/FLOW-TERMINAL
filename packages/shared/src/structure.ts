/* Market structure overlays (order blocks; liquidity and FVG to follow). Prices in paise, times epoch ms. */

export const ORDER_BLOCK_SIZES = ['5m', '15m', '1h'] as const;
export type OrderBlockSize = typeof ORDER_BLOCK_SIZES[number];
export type ZoneState = 'FRESH' | 'TESTED' | 'BROKEN';

export interface OrderBlockZone {
  /** Stable id: size:side:obTime. */
  id: string;
  size: OrderBlockSize;
  side: 'BULLISH' | 'BEARISH';
  top: number;
  bottom: number;
  /** Open time of the order-block candle (where the zone starts). */
  obTime: number;
  /** Open time of the break-of-structure candle. */
  bosTime: number;
  /** Close time of the BOS candle: the zone did not exist before this moment. */
  confirmedAt: number;
  swingPrice: number;
  /** Move from the OB extreme to the BOS close, in ATR. */
  moveAtr: number;
  testedAt: number | null;
  brokenAt: number | null;
  state: ZoneState;
}

export interface StructureBreakMarker { size: OrderBlockSize; side: 'BULLISH' | 'BEARISH'; time: number; price: number; swingPrice: number }

export interface OrderBlockResponse {
  instrumentId: number;
  chartSize: string;
  /** Timeframes analysed: the chart's own (if 5m/15m/1h) plus every higher one. */
  sizes: OrderBlockSize[];
  zones: OrderBlockZone[];
  /** Breaks of structure on the chart's own timeframe. */
  breaks: StructureBreakMarker[];
  asOf: number;
  /** Close time of the last closed candle used, per timeframe. */
  lastClosed: Partial<Record<OrderBlockSize, number | null>>;
  note: string | null;
}

export interface OrderBlockSettings {
  pivotLeft: number;
  pivotRight: number;
  atrPeriod: number;
  minMoveAtr: number;
  /** How far back from the BOS candle to look for the order-block candle. */
  maxObLookback: number;
  /** History used per timeframe (calendar days). */
  lookbackDays5m: number;
  lookbackDays15m: number;
  lookbackDays1h: number;
}
