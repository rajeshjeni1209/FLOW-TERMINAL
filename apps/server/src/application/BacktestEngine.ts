import type { BacktestResult, BacktestTrade } from '@flow/shared';

export type BacktestCandle = { timestamp: number; open: number; high: number; low: number; close: number; volume: number };

const FAST = 9;
const SLOW = 20;

/**
 * Long-only EMA 9/20 crossover on returned candles only.
 * No look-ahead: the signal is evaluated on bar i's close and filled at bar i+1's open.
 * A position still open at the last bar is marked to the last close and reported as open, not as a trade.
 */
export class BacktestEngine {
  run(instrumentId: number, size: string, candles: BacktestCandle[]): BacktestResult {
    const base = { instrumentId, size, candleCount: candles.length };
    if (candles.length < SLOW + 2) {
      return { ...base, trades: [], grossReturnPaise: 0, maxDrawdownPaise: 0, winRate: null, equity: [], openPosition: false,
        warning: `Insufficient candles (${candles.length}; need at least ${SLOW + 2}). Load more history first. No result fabricated.` };
    }

    const fastK = 2 / (FAST + 1);
    const slowK = 2 / (SLOW + 1);
    let emaFast = candles[0].close;
    let emaSlow = candles[0].close;
    let pendingSignal: 'ENTER' | 'EXIT' | null = null;
    let entry: { time: number; price: number } | null = null;
    let realized = 0;
    let peak = 0;
    let maxDrawdown = 0;
    const trades: BacktestTrade[] = [];
    const equity: number[] = [];

    for (let i = 0; i < candles.length; i++) {
      const candle = candles[i];
      // 1) Fill the signal produced by the previous bar's close at this bar's open.
      if (pendingSignal === 'ENTER' && !entry) entry = { time: candle.timestamp, price: candle.open };
      else if (pendingSignal === 'EXIT' && entry) {
        const pnl = candle.open - entry.price;
        trades.push({ entryTime: entry.time, entryPrice: entry.price, exitTime: candle.timestamp, exitPrice: candle.open, pnl });
        realized += pnl;
        entry = null;
      }
      pendingSignal = null;

      // 2) Update indicators with this bar's close; only bars after SLOW warm-up may signal.
      emaFast = candle.close * fastK + emaFast * (1 - fastK);
      emaSlow = candle.close * slowK + emaSlow * (1 - slowK);
      if (i >= SLOW) {
        if (!entry && emaFast > emaSlow) pendingSignal = 'ENTER';
        else if (entry && emaFast < emaSlow) pendingSignal = 'EXIT';
      }

      const markToMarket = realized + (entry ? candle.close - entry.price : 0);
      peak = Math.max(peak, markToMarket);
      maxDrawdown = Math.min(maxDrawdown, markToMarket - peak);
      equity.push(markToMarket);
    }

    const last = candles[candles.length - 1];
    const wins = trades.filter(t => t.pnl > 0).length;
    return {
      ...base,
      trades,
      grossReturnPaise: realized + (entry ? last.close - entry.price : 0),
      maxDrawdownPaise: maxDrawdown,
      winRate: trades.length ? wins / trades.length : null,
      equity: equity.slice(-250),
      openPosition: entry !== null,
      warning: 'Per-unit, gross of costs/slippage. Signals on bar close, fills at next bar open (no look-ahead). Not a guarantee of execution.'
    };
  }
}
