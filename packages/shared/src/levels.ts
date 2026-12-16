/*
 * Support / resistance levels and the level events (breakout / rejection) shown on the chart.
 * Prices in paise. Levels are known at the open (opening range: from 09:30); events use CLOSED 5-minute candles only.
 */

export type LevelKind = 'PDH' | 'PDL' | 'PDC' | 'ORH' | 'ORL' | 'P' | 'R1' | 'S1' | 'R2' | 'S2' | 'ROUND' | 'ZONE';

/** A price-action support/resistance zone: swing highs/lows of earlier sessions that cluster at one price. */
export interface SwingZone {
  low: number; high: number;
  /** Swing highs + swing lows inside the zone (a level that was both is a role-reversal level). */
  touches: number; swingHighs: number; swingLows: number;
  /** Includes a daily swing (higher-timeframe level). */
  daily: boolean;
  /** Open time of the most recent candle that made a swing here. */
  lastTouch: number;
  strength: number;
}

export interface PriceLevel { kind: LevelKind; label: string; price: number; zone?: SwingZone }

export interface LevelSignal {
  /** Open time of the 5-minute candle that produced the event. */
  candleTime: number;
  /** When the event was known: that candle's close. */
  time: number;
  side: 'BULLISH' | 'BEARISH';
  type: 'BREAKOUT' | 'REJECTION';
  level: LevelKind;
  levelPrice: number;
  close: number;
  /** Inside the configured entry window (default 09:30–11:00 IST). */
  inWindow: boolean;
  /** 1-based count of in-window events today; events beyond `maxPerDay` are flagged. */
  seq: number | null;
  overLimit: boolean;
}

export interface LevelsResponse {
  instrumentId: number;
  /** IST date of the session the levels are for. */
  tradeDate: string | null;
  levels: PriceLevel[];
  signals: LevelSignal[];
  window: { start: string; end: string; maxPerDay: number };
  /** Close time of the last closed 5-minute candle used. */
  lastClosed: number | null;
  /** True only during the session with an up-to-date closed candle; otherwise no event counts as new. */
  fresh: boolean;
  roundStep: number | null;
  asOf: number;
  warnings: string[];
}

/** Candles the level functions need (paise). */
export interface LevelBar { timestamp: number; open: number; high: number; low: number; close: number }
