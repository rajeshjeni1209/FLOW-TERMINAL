/*
 * Practice (paper) trading on a replayed day. Prices in paise; minutes are IST minutes of the day (555 = 09:15).
 * The server owns every fill: a click at replay minute m fills at the OPEN of minute m+1 of the real recorded series.
 */
import type { LevelSignal, PriceLevel } from './levels.js';

export type PracticeSource = 'DATASET' | 'SAHI';

export interface PracticeRange {
  /** Dataset (validated third-party 1m options, nearest weekly ATM±10) coverage per underlying symbol. */
  dataset: { symbol: string; from: string; to: string }[];
  /** Days after the dataset come from Sahi (index 1m + option contracts whose IDs are known locally). */
  sahiFrom: string | null;
  note: string;
}

export interface PracticeContract {
  strike: number;
  type: 'CE' | 'PE';
  /** [minute, open, close] per minute, paise. */
  bars: [number, number, number][];
}

export interface PracticeDay {
  instrumentId: number;
  symbol: string;
  date: string;
  source: PracticeSource;
  /** Option expiry used (null when the source does not state it: the dataset is "nearest weekly as served"). */
  expiry: string | null;
  lotSize: number | null;
  /** [minute, index price] per minute (paise). */
  spot: [number, number][];
  contracts: PracticeContract[];
  levels: PriceLevel[];
  /** All level events of the day; the client shows only those with time ≤ the replay clock. */
  signals: LevelSignal[];
  window: { start: string; end: string; maxPerDay: number };
  warnings: string[];
}

export interface PracticeTradeInput {
  instrumentId: number;
  date: string;
  type: 'CE' | 'PE';
  strike: number;
  lots: number;
  /** Replay minute when Buy was clicked (fill: next minute's open). */
  entryClick: number;
  /** Replay minute when Exit was clicked or the auto stop/target triggered (fill: next minute's open). */
  exitClick: number;
  reason: 'MANUAL' | 'STOP' | 'TARGET' | 'DAY_END';
  note?: string;
}

export interface PracticeTrade extends PracticeTradeInput {
  id: number;
  symbol: string;
  source: PracticeSource;
  lotSize: number;
  entryMinute: number;
  entryPrice: number;
  exitMinute: number;
  exitPrice: number;
  gross: number;
  charges: number;
  net: number;
  /** Rules broken at entry (outside the window, over the daily limit, more than 2 lots). */
  flags: string[];
  createdAt: number;
}

export interface PracticeSummary { trades: number; wins: number; net: number; gross: number; charges: number; days: number; flagged: number }

/** IST minute-of-day → "HH:MM". */
export const minuteLabel = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
