/*
 * Market Flow — intraday % change ranking of the NSE F&O stock universe.
 * Universe, prices, volume and OI all come from Sahi; sectors come from NSE's public Nifty 500 industry list.
 */

/** OI build-up from futures price change vs futures OI change (near-month future). */
export const OI_BUILDUPS = ['LONG_BUILDUP', 'SHORT_COVERING', 'SHORT_BUILDUP', 'LONG_UNWINDING', 'NEUTRAL'] as const;
export type OiBuildup = typeof OI_BUILDUPS[number];
/** Compact wire code: index into OI_BUILDUPS, or null when futures data is not available. */
export type OiCode = 0 | 1 | 2 | 3 | 4;

export const OI_LABELS: Record<OiBuildup, string> = {
  LONG_BUILDUP: 'Long build-up', SHORT_COVERING: 'Short covering', SHORT_BUILDUP: 'Short build-up',
  LONG_UNWINDING: 'Long unwinding', NEUTRAL: 'No clear build-up'
};

export interface MarketFlowStock {
  /** Cash (NSE equity) instrument id — what the chart opens. */
  id: number;
  symbol: string;
  /** NSE industry from the Nifty 500 list; null = not available. */
  sector: string | null;
  /** Near-month stock future used for OI; null when none is listed. */
  futureId: number | null;
}

/** State of the whole universe at one minute. Arrays are indexed like `MarketFlowDay.universe`. */
export interface MarketFlowFrame {
  /** Minute open time (epoch ms). Values are the state at the end of that minute. */
  t: number;
  /** % change vs previous close in basis points (1% = 100); null = no price yet. */
  pct: (number | null)[];
  oi: (OiCode | null)[];
}

export interface MarketFlowDay {
  date: string;
  universe: MarketFlowStock[];
  frames: MarketFlowFrame[];
  /** Where the frames came from: live 1-minute snapshots and/or a backfill from Sahi 1-minute candles. */
  sources: { live: number; backfill: number };
}

export interface MarketFlowStatus {
  universeSize: number;
  sectorsSource: string | null;
  sectorsFetchedAt: number | null;
  sectorsMissing: string[];
  lastSnapshotAt: number | null;
  /** Latest exchange trade time seen across the universe. */
  lastTradeAt: number | null;
  backfill: { running: boolean; done: number; total: number; error: string | null; finishedAt: number | null };
}

export interface MarketFlowSettings {
  topN: number;
  /** |futures price change| below this (in %) counts as flat for the OI label. */
  priceNeutralPct: number;
  /** |futures OI change| below this (in %) counts as flat for the OI label. */
  oiNeutralPct: number;
  /** |% change| at or below this (in %) counts as unchanged for advance/decline. */
  unchangedPct: number;
}

export interface AppSettings {
  marketFlow: MarketFlowSettings;
  heatmap: import('./heatmap.js').HeatmapSettings;
  orderBlocks: import('./structure.js').OrderBlockSettings;
}

export const DEFAULT_SETTINGS: AppSettings = {
  marketFlow: { topN: 20, priceNeutralPct: 0, oiNeutralPct: 0, unchangedPct: 0 },
  heatmap: { volumeAvgDays: 20, pctScale: 3, oiScale: 10 },
  orderBlocks: { pivotLeft: 3, pivotRight: 3, atrPeriod: 14, minMoveAtr: 1.5, maxObLookback: 20, lookbackDays5m: 5, lookbackDays15m: 15, lookbackDays1h: 60 }
};

export interface AdvanceDecline { advances: number; declines: number; unchanged: number; ratio: number | null }

/** Advance/decline counts; `ratio` = advances / declines (null when nothing declined). */
export function advanceDecline(pct: (number | null)[], unchangedBp = 0): AdvanceDecline {
  let advances = 0, declines = 0, unchanged = 0;
  for (const p of pct) {
    if (p == null) continue;
    if (p > unchangedBp) advances++;
    else if (p < -unchangedBp) declines++;
    else unchanged++;
  }
  return { advances, declines, unchanged, ratio: declines ? advances / declines : null };
}

/** Indices of stocks with a price, best % change first. Ties keep universe order so the ranking is stable. */
export function rankOrder(pct: (number | null)[], include?: (index: number) => boolean): number[] {
  const order: number[] = [];
  for (let i = 0; i < pct.length; i++) if (pct[i] != null && (!include || include(i))) order.push(i);
  return order.sort((a, b) => (pct[b] as number) - (pct[a] as number) || a - b);
}
