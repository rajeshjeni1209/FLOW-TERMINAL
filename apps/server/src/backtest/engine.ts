import {
  istDayKey, istMinutes, istTimeOnDay,
  type BacktestSettings, type Candle, type OptionLegRef, type SimTrade, type StrategyConfig, type StrategyBacktestResult, type StrategyEvaluation
} from '@flow/shared';
import { candleCloseTime, evaluateStrategy, strategyLookbackCandles } from '../strategy/engine.js';
import { roundTripCharges } from './charges.js';
import { summarize } from './metrics.js';

interface OpenPosition {
  entryTime: number; signalTime: number; entryPrice: number; quantity: number;
  stopLoss: number; target: number; plannedRisk: number; score: number; rulesAtEntry: SimTrade['rulesAtEntry'];
  /** Option mode: the contract held and its last seen premium close. */
  option: OptionLegRef | null; lastClose: number;
  /** Initial risk per unit (paise), initial stop, and the best price seen so far (for breakeven/trailing). */
  riskPerUnit: number; initialStop: number; best: number;
}

interface PendingEntry { signalTime: number; signalDay: string; evaluation: StrategyEvaluation }

/** Premium simulation source: picks the contract at decision time (no look-ahead) and serves its candles. */
export interface OptionSource {
  resolve(timeMs: number, spotPaise: number): OptionLegRef | null;
  candlesOf(instrumentId: number): Candle[];
}

const slip = (price: number, side: 'BUY' | 'SELL', pct: number) => Math.round(price * (side === 'BUY' ? 1 + pct / 100 : 1 - pct / 100));

/** Would the entry rules alone have produced a signal (ignoring freshness/window/limits)? */
function entryRulesMet(config: StrategyConfig, e: StrategyEvaluation): boolean {
  return config.entry.logic === 'ALL'
    ? e.rules.every(r => r.status === 'PASS')
    : e.score >= config.entry.minScore && e.rules.every(r => !r.required || r.status === 'PASS');
}

/** Index of the last element with timestamp ≤ ts (binary search), or -1. */
function lastAtOrBefore(list: Candle[], ts: number): number {
  let lo = 0; let hi = list.length - 1; let ans = -1;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (list[mid].timestamp <= ts) { ans = mid; lo = mid + 1; } else hi = mid - 1; }
  return ans;
}

/**
 * Candle-by-candle simulation. No look-ahead:
 *  - the strategy is evaluated at each candle's CLOSE using only candles closed by then (same engine as LIVE);
 *  - a signal fills at the NEXT candle's open; exit-rule exits also fill at the next open;
 *  - stop/target are checked against each later candle's range; a gap through a level fills at the open;
 *    if one candle touches both, the STOP is assumed first (conservative);
 *  - intraday positions are squared off at the configured time or the session's last candle.
 * `candles` may start before settings.from (warm-up); trades are only opened on dates within [from, to].
 */
export function runBacktest(
  config: StrategyConfig, candlesInput: Candle[], settings: BacktestSettings,
  opts: { aux?: Map<number, Candle[]>; strategyId?: number | null; source?: string; option?: OptionSource } = {}
): StrategyBacktestResult {
  const size = config.timeframe;
  const intraday = size !== '1d';
  const candles = [...new Map(candlesInput.map(c => [c.timestamp, c])).values()].sort((a, b) => a.timestamp - b.timestamp);
  const aux = new Map([...(opts.aux ?? new Map<number, Candle[]>())].map(([id, list]) => [id, [...list].sort((a, b) => a.timestamp - b.timestamp)]));
  const window = strategyLookbackCandles(config);
  const riskRupees = config.risk.mode === 'AMOUNT' ? config.risk.value : config.risk.capital * config.risk.value / 100;
  // Option mode: the premium of the resolved contract is traded — always bought, so long-premium P&L for CE and PE alike.
  const optionMode = !!opts.option && config.instrument.trade.segment === "OPTIONS";
  const tradeDirection = optionMode ? "BULLISH" : config.direction;
  const sign = tradeDirection === "BULLISH" ? 1 : -1;
  const entrySide = tradeDirection === "BULLISH" ? "BUY" : "SELL";
  const exitSide = tradeDirection === "BULLISH" ? "SELL" : "BUY";
  const seriesCache = new Map<number, Candle[]>();
  const barCache = new Map<number, Map<number, Candle>>();
  const seriesOf = (id: number) => { let s = seriesCache.get(id); if (!s) { s = [...opts.option!.candlesOf(id)].sort((a, b) => a.timestamp - b.timestamp); seriesCache.set(id, s); } return s; };
  const barOf = (id: number, ts: number) => { let m = barCache.get(id); if (!m) { m = new Map(seriesOf(id).map(x => [x.timestamp, x])); barCache.set(id, m); } return m.get(ts) ?? null; };
  let skippedNoPremium = 0; let skippedGapThroughStop = 0;
  const hhmm = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
  const windowStart = hhmm(config.timeWindow.start); const windowEnd = hhmm(config.timeWindow.end);

  const trades: SimTrade[] = [];
  const blocked: Record<string, number> = {};
  const warnings: string[] = [];
  let skippedSize = 0; let skippedSessionEnd = 0;
  let pos: OpenPosition | null = null;
  let pending: PendingEntry | null = null;
  let pendingExit = false;
  let day = ''; let tradesToday = 0;

  const close = (exitPriceRaw: number, exitTime: number, reason: SimTrade['exitReason'], applySlip = true) => {
    const p = pos!;
    const exitPrice = applySlip ? slip(exitPriceRaw, exitSide, settings.slippagePct) : exitPriceRaw;
    const points = sign * (exitPrice - p.entryPrice);
    const grossPnl = points / 100 * p.quantity;
    const charges = roundTripCharges(settings.charges, tradeDirection, p.entryPrice, exitPrice, p.quantity);
    const netPnl = grossPnl - charges;
    trades.push({
      entryTime: p.entryTime, signalTime: p.signalTime, entryPrice: p.entryPrice, exitTime, exitPrice, quantity: p.quantity,
      direction: config.direction, exitReason: reason, stopLoss: p.stopLoss, target: p.target, points, grossPnl, charges, netPnl,
      rMultiple: p.plannedRisk > 0 ? netPnl / p.plannedRisk : null, score: p.score, rulesAtEntry: p.rulesAtEntry,
      ...(p.option ? { instrumentId: p.option.instrumentId, instrumentSymbol: p.option.symbol } : {})
    });
    pos = null; pendingExit = false;
  };

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const cDay = istDayKey(c.timestamp);
    const closeTime = candleCloseTime(c, size);
    if (cDay !== day) { day = cDay; tradesToday = 0; }
    const inRange = cDay >= settings.from && cDay <= settings.to;
    const squareOffAt = istTimeOnDay(c.timestamp, config.timeWindow.squareOff);

    // A. Fill a pending entry at this candle's open (same session, before square-off).
    if (pending) {
      const p: PendingEntry = pending; pending = null;
      const optRef = optionMode ? p.evaluation.option : null;
      const fillBar = optRef ? barOf(optRef.instrumentId, c.timestamp) : c;
      if (intraday && (cDay !== p.signalDay || c.timestamp >= squareOffAt)) skippedSessionEnd++;
      else if (!fillBar) skippedNoPremium++;
      else {
        const entryPrice = slip(fillBar.open, entrySide, settings.slippagePct);
        const lv = p.evaluation.levels!;
        // STRUCTURE stops stay at the absolute level (e.g. below the hammer low); other stops keep their distance from the fill.
        const structural = config.stopLoss.type === 'STRUCTURE';
        const stopLoss = structural ? lv.stopLoss : entryPrice - sign * Math.abs(lv.reference - lv.stopLoss);
        const stopDist = sign * (entryPrice - stopLoss);
        const targetDist = config.target.type === 'R_MULTIPLE' ? stopDist * config.target.value : Math.abs(lv.target - lv.reference);
        const quantity = settings.sizing.mode === 'FIXED'
          ? settings.sizing.quantity
          : stopDist > 0 ? Math.floor(Math.floor(riskRupees / (stopDist / 100)) / settings.sizing.lotSize) * settings.sizing.lotSize : 0;
        if (stopDist <= 0) skippedGapThroughStop++;
        else if (quantity < 1) skippedSize++;
        else {
          pos = {
            entryTime: c.timestamp, signalTime: p.signalTime, entryPrice, quantity,
            stopLoss, target: Math.round(entryPrice + sign * targetDist),
            plannedRisk: quantity * stopDist / 100, score: p.evaluation.score,
            rulesAtEntry: p.evaluation.rules.map(r => ({ id: r.id, status: r.status })),
            option: optRef, lastClose: fillBar.open, riskPerUnit: stopDist, initialStop: stopLoss, best: entryPrice
          };
          tradesToday++;
        }
      }
    }

    // B. Manage the open position through this candle.
    if (pos) {
      // Price bar of what is actually held: the option premium in option mode (skip level checks if that window has no candle).
      const bar = pos.option ? barOf(pos.option.instrumentId, c.timestamp) : c;
      if (bar) {
        const { stopLoss: sl, target: tp } = pos;
        const hitStopAtOpen = sign > 0 ? bar.open <= sl : bar.open >= sl;
        const hitTargetAtOpen = sign > 0 ? bar.open >= tp : bar.open <= tp;
        const touchesStop = sign > 0 ? bar.low <= sl : bar.high >= sl;
        const touchesTarget = sign > 0 ? bar.high >= tp : bar.low <= tp;
        // A stop that management has moved is reported as BREAKEVEN (at/beyond entry) or TRAIL.
        const stopReason: SimTrade['exitReason'] = sign * (sl - pos.initialStop) <= 0 ? 'STOP' : sign * (sl - pos.entryPrice) > 0 ? 'TRAIL' : 'BREAKEVEN';
        if (pendingExit && c.timestamp > pos.entryTime) close(bar.open, c.timestamp, 'EXIT_RULE');
        else if (hitStopAtOpen) close(bar.open, c.timestamp, stopReason);
        else if (hitTargetAtOpen) close(bar.open, c.timestamp, 'TARGET');
        else if (touchesStop) close(sl, c.timestamp, stopReason);
        else if (touchesTarget) close(tp, c.timestamp, 'TARGET', false); // limit-style fill at the target, no slippage
        if (pos) {
          pos.lastClose = bar.close;
          // Trade management, decided on this CLOSED candle and applied from the next one (no intra-candle look-ahead).
          const m = config.management;
          if (m) {
            const open: OpenPosition = pos;
            open.best = sign > 0 ? Math.max(open.best, bar.high) : Math.min(open.best, bar.low);
            const gainedR = sign * (open.best - open.entryPrice) / open.riskPerUnit;
            let next = open.stopLoss;
            if (m.breakevenAtR != null && gainedR >= m.breakevenAtR) next = sign > 0 ? Math.max(next, open.entryPrice) : Math.min(next, open.entryPrice);
            if (m.trailAfterR != null && m.trailR != null && gainedR >= m.trailAfterR) {
              const trail = open.best - sign * m.trailR * open.riskPerUnit;
              next = sign > 0 ? Math.max(next, trail) : Math.min(next, trail);
            }
            open.stopLoss = Math.round(next);
          }
        }
      }
      if (pos && intraday) {
        const next = candles[i + 1];
        const lastOfSession = !next || istDayKey(next.timestamp) !== cDay;
        if (closeTime >= squareOffAt || lastOfSession) close(pos.lastClose, closeTime, next ? 'SQUARE_OFF' : 'END_OF_DATA');
      }
    }

    // C. Evaluate at this candle's close (only closed candles up to i are visible).
    if (!inRange && !pos) continue;
    // Flat and no entry possible (outside the entry window / daily limit reached): the engine would return NEUTRAL — skip the work.
    if (!pos && intraday) {
      const t = istMinutes(closeTime);
      if (t < windowStart || t >= windowEnd || tradesToday >= config.maxTradesPerDay) continue;
    }
    const from = Math.max(0, i - window + 1);
    const auxSlice = new Map([...aux].map(([id, list]) => { const j = lastAtOrBefore(list, c.timestamp); return [id, list.slice(Math.max(0, j - window + 1), j + 1)]; }));
    // Option mode: the contract is chosen from the index close at THIS candle (no look-ahead); while holding, keep the held contract.
    let option: { ref: OptionLegRef; candles: Candle[] } | null = null;
    if (optionMode) {
      const ref = pos?.option ?? opts.option!.resolve(closeTime, c.close);
      if (ref) { const s = seriesOf(ref.instrumentId); const j = lastAtOrBefore(s, c.timestamp); option = { ref, candles: s.slice(Math.max(0, j - window + 1), j + 1) }; }
    }
    const e = evaluateStrategy(config, { candles: candles.slice(from, i + 1), now: closeTime, mode: 'HISTORICAL', aux: auxSlice, tradesToday, strategyId: opts.strategyId ?? null, option });
    if (pos) { if (e.exit.triggered) pendingExit = true; continue; }
    if (!inRange) continue;
    if (e.signal !== 'NEUTRAL' && i < candles.length - 1) pending = { signalTime: closeTime, signalDay: cDay, evaluation: e };
    else if (e.signal === 'NEUTRAL' && e.blockedBy.length && entryRulesMet(config, e)) {
      const key = e.blockedBy[0].replace(/\d+/g, 'N').replace(/:.*$/, '');
      blocked[key] = (blocked[key] ?? 0) + 1;
    }
  }
  if (pos) { const last = candles[candles.length - 1]; close((pos as OpenPosition).lastClose, candleCloseTime(last, size), 'END_OF_DATA'); }

  if (optionMode) warnings.push('P&L is simulated on the option PREMIUM of the contract chosen at each signal (nearest expiry, ATM/offset from the scrip master). Coverage is limited to contracts whose candles are archived locally — Sahi drops expired contracts.');
  if (optionMode && skippedNoPremium) warnings.push(`${skippedNoPremium} signal(s) skipped: no premium candle at the entry time.`);
  if (!optionMode && config.instrument.trade.segment === 'OPTIONS') warnings.push('P&L is simulated on the signal instrument (underlying), not on option premiums — Sahi option history for expired contracts is not verified/available. Option P&L will differ (delta, theta, IV).');
  if ([...config.entry.rules].some(r => r.type === 'BID_ASK_IMBALANCE')) warnings.push('BID_ASK_IMBALANCE is live-only (no historical order book): this strategy cannot signal in a backtest.');
  if (skippedSize) warnings.push(`${skippedSize} signal(s) skipped: risk per trade too small for one ${settings.sizing.mode === 'RISK' ? `lot of ${settings.sizing.lotSize}` : 'unit'} at that stop distance.`);
  if (skippedGapThroughStop) warnings.push(`${skippedGapThroughStop} signal(s) skipped: the entry price was already beyond the structure stop.`);
  if (skippedSessionEnd) warnings.push(`${skippedSessionEnd} signal(s) skipped: no candle left in the same session before square-off.`);
  if (settings.charges.preset !== 'NONE') warnings.push('Charges are approximations (UNVERIFIED rates); check them against your broker contract note.');

  const inRangeCandles = candles.filter(c => { const d = istDayKey(c.timestamp); return d >= settings.from && d <= settings.to; });
  return {
    id: null, strategyId: opts.strategyId ?? null, strategyName: config.name, instrumentId: config.instrument.underlyingId, timeframe: size,
    settings, createdAt: Date.now(),
    data: {
      candles: inRangeCandles.length, firstCandle: inRangeCandles[0]?.timestamp ?? null, lastCandle: inRangeCandles.at(-1)?.timestamp ?? null,
      sessions: new Set(inRangeCandles.map(c => istDayKey(c.timestamp))).size, source: opts.source ?? 'Sahi historical candles'
    },
    ...summarize(trades),
    signalsBlocked: blocked,
    warnings
  };
}
