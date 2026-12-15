import type { Candle, StrategyConfig, StrategyEvaluation } from '@flow/shared';
import type { Gateway } from '../api/Gateway.js';
import type { OrderFlowAnalytics } from '../application/OrderFlowAnalytics.js';
import type { SahiRestMarketDataProvider } from '../infrastructure/SahiRestMarketDataProvider.js';
import { CANDLE_MS, evaluateStrategy, strategyLookbackCandles } from './engine.js';
import { OptionResolver, optionTypeFor, optionUniverse, toRef, underlyingSymbol, usesOptionLeg } from './options.js';

const DAY_MS = 86_400_000;
const SESSION_MINUTES = 375; // 09:15–15:30

/**
 * Calendar span to request so that at least `count` closed candles exist, allowing for nights,
 * weekends and a margin for holidays. Sahi returns at most 2500 candles per call (most recent first page).
 */
export function lookbackMs(config: StrategyConfig, count: number): number {
  if (config.timeframe === '1d') return Math.ceil(count * 7 / 5 + 10) * DAY_MS;
  const perDay = Math.max(1, Math.floor(SESSION_MINUTES / (CANDLE_MS[config.timeframe] / 60_000)));
  const sessions = Math.ceil(count / perDay);
  return Math.ceil(sessions * 7 / 5 + 4) * DAY_MS;
}

export const toCandles = (rows: unknown[]): Candle[] => (rows as number[][])
  .filter(r => Array.isArray(r) && r.length >= 6)
  .map(r => ({ timestamp: r[0], open: r[1], high: r[2], low: r[3], close: r[4], volume: r[5], openInterest: r[6] }))
  .sort((a, b) => a.timestamp - b.timestamp);

/** Live evaluation: fresh candles from Sahi + the latest tick/order flow held by the gateway. */
export class StrategyService {
  constructor(private rest: SahiRestMarketDataProvider, private gateway: Gateway, private orderFlow: OrderFlowAnalytics) {}

  async evaluateLive(config: StrategyConfig, strategyId: number | null = null, tradesToday = 0): Promise<StrategyEvaluation> {
    const now = Date.now();
    const id = config.instrument.underlyingId;
    const all = [...config.entry.rules, ...config.exit.rules];
    const lookback = strategyLookbackCandles(config);
    const from = now - lookbackMs(config, lookback);
    const primaryOi = all.some(r => r.type === 'OI_CHANGE' && !r.instrumentId);
    // Closed candles only (include_partial=false); the engine also discards anything not final at `now`.
    const primary = await this.rest.getCandles(id, config.timeframe, from, now, false, primaryOi);
    const aux = new Map<number, Candle[]>();
    for (const auxId of new Set(all.flatMap(r => (r.type === 'OI_CHANGE' && r.instrumentId ? [r.instrumentId] : [])))) {
      aux.set(auxId, toCandles((await this.rest.getCandles(auxId, config.timeframe, from, now, false, true)).candles).slice(-lookback));
    }
    const candles = toCandles(primary.candles).slice(-lookback);
    const tick = this.gateway.latestTick(id) ?? null;
    // OPTIONS: resolve the contract that would be bought now (nearest expiry, ATM/offset) and load its premium candles.
    let option = null;
    if (usesOptionLeg(config)) {
      const symbol = await underlyingSymbol(id, this.rest);
      const spot = tick && !tick.stale ? tick.lastTradePricePaise : candles.at(-1)?.close;
      const contract = symbol && spot ? new OptionResolver(optionUniverse(symbol)).resolve(now, spot, optionTypeFor(config), config.instrument.trade.strike ?? 'ATM', config.instrument.trade.strikeOffset ?? 0) : null;
      if (contract) option = { ref: toRef(contract), candles: toCandles((await this.rest.getCandles(contract.id, config.timeframe, from, now, false, false)).candles).slice(-lookback) };
    }
    const [orderFlow] = this.orderFlow.getSnapshot([id]);
    return evaluateStrategy(config, { candles, now, mode: 'LIVE', strategyId, tick, orderFlow: orderFlow ?? null, aux, option, tradesToday });
  }
}
