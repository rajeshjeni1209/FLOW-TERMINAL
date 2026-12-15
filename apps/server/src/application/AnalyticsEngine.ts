import type { SignalDirection, SignalResult } from '@flow/shared';

export type CandleRow = { timestamp: number; open: number; high: number; low: number; close: number; volume: number };

const MIN_CANDLES = 50; // EMA 50 needs at least this much history to be meaningful.

function ema(values: number[], period: number): number[] {
  if (!values.length) return [];
  const k = 2 / (period + 1);
  const result: number[] = [values[0]];
  for (let i = 1; i < values.length; i++) result.push(values[i] * k + result[i - 1] * (1 - k));
  return result;
}

export class AnalyticsEngine {
  analyze(instrumentId: number, candles: CandleRow[], stale: boolean): SignalResult {
    const neutral = (reason: string, invalidation: string): SignalResult =>
      ({ instrumentId, direction: 'NEUTRAL', score: 0, reasons: [reason], invalidation, candleCount: candles.length });
    if (stale) return neutral('No fresh market data — signals disabled', 'Wait for a fresh quote/candle');
    if (candles.length < MIN_CANDLES) return neutral(`Only ${candles.length} candles stored; need ${MIN_CANDLES} for EMA 50`, 'Load more history on the chart first');

    const closes = candles.map(c => c.close);
    const ema9 = ema(closes, 9); const ema20 = ema(closes, 20); const ema50 = ema(closes, 50);
    const last = closes.length - 1;
    let vwapNumerator = 0; let totalVolume = 0;
    for (const c of candles) {
      vwapNumerator += ((c.high + c.low + c.close) / 3) * c.volume;
      totalVolume += c.volume;
    }
    // VWAP across the analysed candle range (not a session VWAP).
    const vwap = totalVolume ? vwapNumerator / totalVolume : 0;
    const close = closes[last];
    let score = 0; const reasons: string[] = [];
    if (ema9[last] > ema20[last] && ema20[last] > ema50[last]) { score += 40; reasons.push('EMA 9 > 20 > 50 (bullish alignment)'); }
    else if (ema9[last] < ema20[last] && ema20[last] < ema50[last]) { score -= 40; reasons.push('EMA 9 < 20 < 50 (bearish alignment)'); }
    else reasons.push('EMAs not aligned');
    if (vwap && close > vwap) { score += 20; reasons.push('Close above range VWAP'); }
    else if (vwap && close < vwap) { score -= 20; reasons.push('Close below range VWAP'); }
    const direction: SignalDirection = score >= 20 ? 'BULLISH' : score <= -20 ? 'BEARISH' : 'NEUTRAL';
    return {
      instrumentId, direction, score, reasons, candleCount: candles.length,
      invalidation: direction === 'BULLISH' ? 'Close below VWAP or EMA 20' : direction === 'BEARISH' ? 'Close above VWAP or EMA 20' : 'EMA and VWAP alignment not confirmed',
      vwap, ema9: ema9[last], ema20: ema20[last], ema50: ema50[last]
    };
  }
}
