/*
 * Expiry-day short straddle — PAPER only (user, 2026-12-19). On an underlying's expiry day (from the scrip master)
 * sell its ATM CE + PE at the entry time, buy each leg back when its price reaches entry × (1 + stop %), close the rest
 * at the exit time. Paper ledger only: nothing in this feature can place, modify or cancel an order.
 */

export interface StraddleSettings {
  enabled: boolean;
  /** Index / stock instrument IDs (not options or futures), up to 5. */
  underlyings: number[];
  lots: number;
  /** Per-leg stop: buy the leg back when its price ≥ entry × (1 + stopPct / 100). */
  stopPct: number;
  /** HH:MM IST. Entries are tried from here for `entryGraceMin` minutes, then the day is skipped. */
  entryTime: string;
  exitTime: string;
  slippagePct: number;
  /**
   * Protective wings: also BUY an OTM CE this many strikes above and an OTM PE this many strikes below the ATM strike
   * (0 = no wings). A wing is sold when the short leg on its side stops, else at the exit time.
   */
  wingSteps: number;
  /**
   * Second paper variant (user, 2026-12-24), run next to the main one on the same expiry days and instruments:
   * sell a strangle `strikeOffset` listed strikes OTM on each side (0 = ATM straddle) at its own entry time, with its own
   * per-leg stop; wings, lots, exit time and slippage are shared with the main variant. Separate positions and results.
   */
  variantB: StraddleVariantSettings;
}

export interface StraddleVariantSettings {
  enabled: boolean;
  entryTime: string;
  strikeOffset: number;
  stopPct: number;
}

/** A = the main rule (entryTime / stopPct, ATM straddle); B = settings.variantB. */
export type StraddleVariant = 'A' | 'B';

/** LEG_STOP = a wing sold because the short leg on its side stopped. */
export type StraddleLegExit = 'STOP' | 'TIME' | 'DAY_END' | 'LEG_STOP';
/** SHORT = sold ATM leg; WING = bought protective OTM leg. */
export type StraddleLegRole = 'SHORT' | 'WING';

export interface StraddleLeg {
  id: number;
  positionId: number;
  optionId: number;
  optionSymbol: string | null;
  optionType: 'CE' | 'PE';
  role: StraddleLegRole;
  strike: number;
  /** Paise, after slippage (a sell fills below the LTP, a buy above). */
  entryPrice: number;
  /** Short legs only; 0 for wings. */
  stopPrice: number;
  status: 'OPEN' | 'CLOSED';
  exitAt: number | null;
  exitPrice: number | null;
  exitReason: StraddleLegExit | null;
  gross: number | null;
  charges: number | null;
}

export interface StraddlePosition {
  id: number;
  variant: StraddleVariant;
  underlyingId: number;
  underlyingName: string;
  tradeDate: string;
  expiry: string;
  lots: number;
  lotSize: number;
  qty: number;
  entryAt: number;
  indexEntry: number;
  status: 'OPEN' | 'CLOSED';
  exitAt: number | null;
  gross: number | null;
  charges: number | null;
  net: number | null;
  legs: StraddleLeg[];
}

export interface StraddleSummary {
  trades: number;
  wins: number;
  winRate: number | null;
  profitFactor: number | null;
  net: number;
  expectancy: number | null;
  maxDrawdown: number;
  /** The same closed straddles counted on their short legs only = what they would have made without wings. */
  netWithoutWings: number;
  profitFactorWithoutWings: number | null;
}

export interface StraddleStatus {
  mode: 'PAPER';
  realOrders: false;
  settings: StraddleSettings;
  session: boolean;
  running: boolean;
  today: string;
  underlyings: { underlyingId: number; name: string; lastPrice: number | null; stale: boolean; nearestExpiry: string | null; expiryToday: boolean; note: string }[];
  open: (Omit<StraddlePosition, 'legs'> & { legs: (StraddleLeg & { ltp: number | null; unrealised: number | null })[]; unrealised: number | null })[];
  /** Variant A (the main rule). */
  summary: StraddleSummary;
  summaryB: StraddleSummary;
  rules: string[];
  study: string;
}

export interface StraddleEvent { id: number; at: number; tradeDate: string; underlyingId: number | null; type: string; message: string }
