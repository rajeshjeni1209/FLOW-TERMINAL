import { OI_BUILDUPS, type MarketFlowFrame, type MarketFlowSettings, type OiBuildup, type OiCode } from '@flow/shared';

/** Raw state of one stock at the end of one minute. Prices in paise; OI in contracts' quantity as Sahi reports it. */
export interface FlowRow {
  instrumentId: number;
  minute: number;
  ltp: number;
  prevClose: number | null;
  volume: number | null;
  futLtp: number | null;
  futPrevClose: number | null;
  futOi: number | null;
  futPrevOi: number | null;
}

/** % change in basis points (1% = 100), rounded; null when either price is missing. */
export function pctChangeBp(price: number | null | undefined, reference: number | null | undefined): number | null {
  if (price == null || reference == null || reference <= 0 || price <= 0) return null;
  return Math.round((price - reference) / reference * 10_000);
}

/**
 * OI build-up from the near-month future: price up + OI up = long build-up, price up + OI down = short covering,
 * price down + OI up = short build-up, price down + OI down = long unwinding. A move inside the neutral band → NEUTRAL.
 * Null when futures price or OI is not available.
 */
export function classifyOi(futPriceBp: number | null, futOiBp: number | null, s: Pick<MarketFlowSettings, 'priceNeutralPct' | 'oiNeutralPct'>): OiBuildup | null {
  if (futPriceBp == null || futOiBp == null) return null;
  if (Math.abs(futPriceBp) <= s.priceNeutralPct * 100 || Math.abs(futOiBp) <= s.oiNeutralPct * 100) return 'NEUTRAL';
  if (futPriceBp > 0) return futOiBp > 0 ? 'LONG_BUILDUP' : 'SHORT_COVERING';
  return futOiBp > 0 ? 'SHORT_BUILDUP' : 'LONG_UNWINDING';
}

export const oiCode = (b: OiBuildup | null): OiCode | null => (b == null ? null : OI_BUILDUPS.indexOf(b) as OiCode);

export function rowValues(row: Pick<FlowRow, 'ltp' | 'prevClose' | 'futLtp' | 'futPrevClose' | 'futOi' | 'futPrevOi'>, s: MarketFlowSettings) {
  return {
    pct: pctChangeBp(row.ltp, row.prevClose),
    oi: oiCode(classifyOi(pctChangeBp(row.futLtp, row.futPrevClose), pctChangeBp(row.futOi, row.futPrevOi), s))
  };
}

/**
 * Minute frames for `ids` from stored rows. A stock with no row in a minute (no trade) keeps its previous
 * minute's state — that is its real last state, nothing is interpolated. Before its first row it is null.
 */
export function buildFrames(ids: number[], rows: FlowRow[], s: MarketFlowSettings): MarketFlowFrame[] {
  const position = new Map(ids.map((id, i) => [id, i]));
  const byMinute = new Map<number, FlowRow[]>();
  for (const row of rows) {
    if (!position.has(row.instrumentId)) continue;
    const list = byMinute.get(row.minute) ?? [];
    list.push(row);
    byMinute.set(row.minute, list);
  }
  const pct: (number | null)[] = ids.map(() => null);
  const oi: (OiCode | null)[] = ids.map(() => null);
  const frames: MarketFlowFrame[] = [];
  for (const minute of [...byMinute.keys()].sort((a, b) => a - b)) {
    for (const row of byMinute.get(minute)!) {
      const i = position.get(row.instrumentId)!;
      const v = rowValues(row, s);
      pct[i] = v.pct;
      oi[i] = v.oi;
    }
    frames.push({ t: minute, pct: [...pct], oi: [...oi] });
  }
  return frames;
}

type CandleRow = number[]; // [ts, o, h, l, c, v(, oi)]

/**
 * Backfill rows from Sahi 1-minute candles: cash close per minute, plus the future's close and OI (7th column,
 * requested with oi=true) carried forward to minutes where the future did not trade.
 */
export function rowsFromCandles(instrumentId: number, cash: CandleRow[], fut: CandleRow[] | null,
  ref: { prevClose: number | null; futPrevClose: number | null; futPrevOi: number | null }): FlowRow[] {
  const futByMinute = new Map((fut ?? []).map(c => [Number(c[0]), c]));
  const futMinutes = [...futByMinute.keys()].sort((a, b) => a - b);
  let fi = 0;
  let lastFut: CandleRow | undefined;
  const rows: FlowRow[] = [];
  let cumulativeVolume = 0;
  for (const c of [...cash].sort((a, b) => Number(a[0]) - Number(b[0]))) {
    const minute = Number(c[0]);
    while (fi < futMinutes.length && futMinutes[fi] <= minute) lastFut = futByMinute.get(futMinutes[fi++]);
    cumulativeVolume += Number(c[5] ?? 0);
    const futOi = lastFut && lastFut.length > 6 && Number(lastFut[6]) > 0 ? Number(lastFut[6]) : null;
    rows.push({
      instrumentId, minute, ltp: Number(c[4]), prevClose: ref.prevClose, volume: cumulativeVolume,
      futLtp: lastFut ? Number(lastFut[4]) : null, futPrevClose: ref.futPrevClose, futOi, futPrevOi: ref.futPrevOi
    });
  }
  return rows;
}
