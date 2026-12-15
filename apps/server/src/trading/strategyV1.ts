import type { StrategyConfig } from '@flow/shared';
import { validateStrategy } from '../strategy/schema.js';
import type { RiskSettings } from './types.js';

/*
 * The user's entry rules (all must pass) as two Stage-1 strategy configs (long and short) so BACKTEST, PAPER,
 * APPROVAL and LIVE evaluate exactly the same thing:
 *  1 HTF_TREND (15m) · 2 ORDER_BLOCK fresh retest · 3 SWEEP_OR_BOS on closed candles · 4 VOLUME_EXPANSION ≥ 1.5×
 *  5 BREADTH market + sector · 6 STRUCTURE stop beyond the order block, target as R multiple (sizing enforces ≥ 1:2 after charges)
 *  7 SPREAD (live) + freshness + window 09:30–14:45 (engine); square-off 15:10.
 */
export interface StrategyParams { targetR: number; impulseAtr: number; within: number }

/** A-priori tuning grid (fixed before looking at results): 2 × 2 × 2 = 8 combinations. */
export const PARAM_GRID: StrategyParams[] = [2.5, 3].flatMap(targetR => [1.5, 2].flatMap(impulseAtr => [6, 12].map(within => ({ targetR, impulseAtr, within }))));

export function buildConfigs(p: StrategyParams, settings: RiskSettings): StrategyConfig[] {
  return (['BULLISH', 'BEARISH'] as const).map(direction => {
    const bull = direction === 'BULLISH';
    const side = bull ? 'BULLISH' : 'BEARISH';
    const raw = {
      schemaVersion: 1, name: `AutoTrade v1 ${bull ? 'LONG' : 'SHORT'} · ${p.targetR}R · OB ${p.impulseAtr}×ATR · sweep/BOS ≤${p.within}`,
      instrument: { underlyingId: 1, trade: { segment: 'EQUITY' } }, timeframe: '5m', direction,
      entry: { logic: 'ALL', rules: [
        { id: 'trend15m', type: 'HTF_TREND', direction: bull ? 'UP' : 'DOWN', fast: 20, slow: 50 },
        { id: 'orderBlock', type: 'ORDER_BLOCK', side, lookback: 60, impulseAtr: p.impulseAtr, impulseCandles: 3, atrPeriod: 14 },
        { id: 'sweepOrBos', type: 'SWEEP_OR_BOS', side, swingLookback: 20, within: p.within },
        { id: 'volume', type: 'VOLUME_EXPANSION', lookback: 20, multiplier: 1.5 },
        { id: 'breadth', type: 'BREADTH', side, minMarketPct: 55, minSectorPct: 50, minSectorMembers: 3 },
        { id: 'spread', type: 'SPREAD', maxSpreadPct: 0.05 }
      ] },
      stopLoss: { type: 'STRUCTURE', value: 0.05 },
      target: { type: 'R_MULTIPLE', value: p.targetR },
      maxTradesPerDay: settings.maxTradesPerDay,
      timeWindow: { start: '09:30', end: '14:45', squareOff: '15:10' },
      risk: { mode: 'PERCENT_OF_CAPITAL', value: settings.riskPerTradePct, capital: settings.capital }
    };
    const v = validateStrategy(raw);
    if (!v.ok) throw new Error(`AutoTrade config invalid: ${v.errors.join('; ')}`);
    return v.config;
  });
}
