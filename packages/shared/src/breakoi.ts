/*
 * Morning-range break + OI confirmation → sell the break-side ATM option — PAPER only (user, 2026-12-24).
 * After the range end (default 11:00) the server reads the OI build-up of the nearest expiry's ATM ± band strikes
 * since the baseline time (default 09:20). Only when it is strong enough does it watch for the first break of the
 * morning range; a break in the direction the OI points to is traded by selling the ATM option on the break side
 * (up-break → PE, down-break → CE) with a premium stop and a time exit.
 * Paper ledger only: nothing in this feature can place, modify or cancel an order.
 */

export interface BreakOiSettings {
  enabled: boolean;
  /** Index / stock instrument IDs (not options or futures), up to 5. */
  underlyings: number[];
  lots: number;
  /** HH:MM IST — the morning range is the 1-minute closes from 09:15 until this time; OI is read at this time. */
  rangeEnd: string;
  /** HH:MM IST — OI change is measured from this time to the range end. */
  baselineTime: string;
  /** Strikes either side of ATM summed for the OI read. */
  band: number;
  /** Minimum |OI build-up| in % of total band OI: (ΔPE OI − ΔCE OI) / (CE OI + PE OI) × 100. */
  minBuildUpPct: number;
  /** HH:MM IST — breaks of a 1-minute candle that opens after this are not traded. */
  lastBreak: string;
  /** Buy back when the option's price ≥ entry × (1 + stopPct / 100). */
  stopPct: number;
  exitTime: string;
  slippagePct: number;
}

/** Day state per underlying. WATCHING = strong OI read, waiting for the first break. */
export type BreakOiDayStatus = 'WATCHING' | 'NO_SIGNAL' | 'DISAGREED' | 'NO_BREAK' | 'LATE' | 'TRADED' | 'SKIPPED';

export interface BreakOiDay {
  underlyingId: number;
  tradeDate: string;
  status: BreakOiDayStatus;
  /** Paise. */
  rangeHigh: number | null;
  rangeLow: number | null;
  /** % of band OI; > 0 = PE OI built more than CE OI (OI points up). */
  buildUpPct: number | null;
  pcr: number | null;
  contracts: number;
  note: string;
}

export type BreakOiExit = 'STOP' | 'TIME' | 'DAY_END';

export interface BreakOiPosition {
  id: number;
  underlyingId: number;
  underlyingName: string;
  tradeDate: string;
  direction: 'UP' | 'DOWN';
  buildUpPct: number;
  optionId: number;
  optionSymbol: string | null;
  optionType: 'CE' | 'PE';
  strike: number;
  expiry: string;
  lots: number;
  lotSize: number;
  qty: number;
  indexEntry: number;
  entryAt: number;
  /** Paise, after slippage. */
  entryPrice: number;
  stopPrice: number;
  status: 'OPEN' | 'CLOSED';
  exitAt: number | null;
  exitPrice: number | null;
  exitReason: BreakOiExit | null;
  gross: number | null;
  charges: number | null;
  net: number | null;
}

export interface BreakOiSummary {
  trades: number;
  wins: number;
  winRate: number | null;
  profitFactor: number | null;
  net: number;
  expectancy: number | null;
  maxDrawdown: number;
}

export interface BreakOiStatus {
  mode: 'PAPER';
  realOrders: false;
  settings: BreakOiSettings;
  session: boolean;
  running: boolean;
  today: string;
  underlyings: { underlyingId: number; name: string; lastPrice: number | null; stale: boolean; day: BreakOiDay | null }[];
  open: (BreakOiPosition & { ltp: number | null; unrealised: number | null })[];
  summary: BreakOiSummary;
  rules: string[];
  study: string;
}

export interface BreakOiEvent { id: number; at: number; tradeDate: string; underlyingId: number | null; type: string; message: string }
