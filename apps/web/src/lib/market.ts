import { isRegularSession, type CandleSize } from '@flow/shared';

const IST_OFFSET_MS = 5.5 * 3600_000;

/** Session label for the top bar. Exchange holidays are NOT checked. */
export function marketSession(now = Date.now()): { open: boolean; label: string } {
  if (isRegularSession(now)) return { open: true, label: 'Market hours' };
  const ist = new Date(now + IST_OFFSET_MS);
  const day = ist.getUTCDay();
  if (day === 0 || day === 6) return { open: false, label: 'Weekend' };
  return { open: false, label: ist.getUTCHours() * 60 + ist.getUTCMinutes() < 9 * 60 + 15 ? 'Pre-open' : 'Closed' };
}
export const CANDLE_MS: Record<CandleSize, number> = {
  '1m': 60_000, '2m': 120_000, '3m': 180_000, '5m': 300_000, '15m': 900_000, '30m': 1_800_000, '1h': 3_600_000, '1d': 86_400_000
};

export const RANGES = ['1W', '1M', '6M', '1Y', 'ALL'] as const;
export type Range = typeof RANGES[number];
const RANGE_MS: Record<Exclude<Range, 'ALL'>, number> = { '1W': 7 * 86_400_000, '1M': 30 * 86_400_000, '6M': 182 * 86_400_000, '1Y': 365 * 86_400_000 };

/** Ranges offered per timeframe, to keep request sizes reasonable. ALL pages through every 1D candle. */
export function rangesFor(size: CandleSize): readonly Range[] {
  if (size === '1d') return RANGES;
  if (size === '1h') return ['1W', '1M', '6M', '1Y'];
  return ['1W', '1M'];
}

export function candleQuery(instrumentId: number, size: CandleSize, range: Range, now = Date.now()): string {
  const params = new URLSearchParams({ instrument_id: String(instrumentId), size, to: String(now), include_partial: 'true', oi: 'false' });
  if (range === 'ALL') params.set('all', 'true');
  else params.set('from', String(now - RANGE_MS[range]));
  return `/api/market/candles?${params}`;
}
