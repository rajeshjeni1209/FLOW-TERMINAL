/** Pure helpers for the market heatmap. Prices in paise; traded value returned in rupees. */

/** Traded value in rupees = volume × day VWAP (Sahi `average_price`, paise). Null when either is missing. */
export function tradedValueRupees(volume: number | null | undefined, vwapPaise: number | null | undefined): number | null {
  if (volume == null || vwapPaise == null || volume <= 0 || vwapPaise <= 0) return null;
  return (volume * vwapPaise) / 100;
}

/** today's volume / average daily volume; null without both. */
export function volumeRatio(volume: number | null | undefined, avgVolume: number | null | undefined): number | null {
  if (volume == null || avgVolume == null || avgVolume <= 0 || volume < 0) return null;
  return volume / avgVolume;
}

/**
 * Average daily volume over the last `days` COMPLETED sessions before `today` (IST "YYYY-MM-DD").
 * Candle rows are Sahi daily candles [ts, o, h, l, c, v]; today's (partial) candle and zero-volume days
 * (holidays echoed by the feed) are excluded. Null when fewer than half the requested days are available.
 */
export function averageDailyVolume(candles: number[][], today: string, days: number, dayKey: (ms: number) => string): { avg: number; used: number } | null {
  const completed = candles
    .filter(c => c.length >= 6 && dayKey(Number(c[0])) < today && Number(c[5]) > 0)
    .sort((a, b) => Number(a[0]) - Number(b[0]))
    .slice(-days);
  if (completed.length < Math.ceil(days / 2)) return null;
  return { avg: completed.reduce((s, c) => s + Number(c[5]), 0) / completed.length, used: completed.length };
}
