import {
  istMinutes, istTimeOnDay, isRegularSession, isTickStale,
  type Candle, type CandleSize, type LiveTick, type MarketQuote, type OptionLegRef, type OrderFlowSnapshot, type RuleConfig, type RuleResult, type StrategyConfig, type StrategyEvaluation
} from '@flow/shared';
import { candlesRequired, evaluateRule, type BreadthSnapshot, type RuleContext } from './rules.js';

export const CANDLE_MS: Record<CandleSize, number> = { '1m': 60_000, '2m': 120_000, '3m': 180_000, '5m': 300_000, '15m': 900_000, '30m': 1_800_000, '1h': 3_600_000, '1d': 86_400_000 };
/** Allowed lag between the last closed candle and "now" in LIVE mode, on top of one interval (feed/REST latency). */
const CANDLE_GRACE_MS = 120_000;
/** Daily candles: last closed day may be this old in LIVE mode (weekends). Exchange holidays are not known. */
const DAILY_MAX_AGE_MS = 4 * 86_400_000;

/**
 * When a candle's data is final. Sahi timestamps are candle OPEN times (docs). Intraday: open + interval
 * (the last candle of the day may be shorter; it still finalises no later than this). Daily: 15:30 IST that day.
 */
export function candleCloseTime(candle: Candle, size: CandleSize): number {
  return size === '1d' ? istTimeOnDay(candle.timestamp, '15:30') : candle.timestamp + CANDLE_MS[size];
}

/** Candles whose data was final at `now`, ascending and de-duplicated — the only data a rule may see. */
export function closedCandles(candles: Candle[], size: CandleSize, now: number): Candle[] {
  // Fast path: already strictly ascending (the backtester and REST loader provide this) — just cut at `now`.
  let ascending = true;
  for (let i = 1; i < candles.length && ascending; i++) ascending = candles[i].timestamp > candles[i - 1].timestamp;
  if (ascending) { let end = candles.length; while (end > 0 && candleCloseTime(candles[end - 1], size) > now) end--; return candles.slice(0, end); }
  const byTime = new Map<number, Candle>();
  for (const c of candles) if (candleCloseTime(c, size) <= now) byTime.set(c.timestamp, c);
  return [...byTime.values()].sort((a, b) => a.timestamp - b.timestamp);
}

export function strategyCandlesRequired(config: StrategyConfig): number {
  return Math.max(1, ...[...config.entry.rules, ...config.exit.rules].map(r => candlesRequired(r, config.timeframe)));
}

/**
 * Candles to hand the engine per evaluation, identical in LIVE and backtests so both compute the same values:
 * 3× warm-up lets EMAs converge (seed weight < 0.3%), plus one full session for the session VWAP.
 */
export function strategyLookbackCandles(config: StrategyConfig): number {
  const required = strategyCandlesRequired(config);
  const perSession = config.timeframe === '1d' ? 1 : Math.ceil(375 / (CANDLE_MS[config.timeframe] / 60_000));
  return Math.max(required * 3, required + perSession + 5);
}

export interface EvaluationInput {
  /** Candles of config.instrument.underlyingId at config.timeframe (partial candles are ignored). */
  candles: Candle[];
  /** Decision time. LIVE: wall clock. HISTORICAL: the simulated time (e.g. a candle's close). */
  now: number;
  mode: 'LIVE' | 'HISTORICAL';
  strategyId?: number | null;
  /** LIVE: latest tick of the signal instrument; required for freshness. */
  tick?: LiveTick | null;
  orderFlow?: OrderFlowSnapshot | null;
  /** Candles of other instruments referenced by rules (OI_CHANGE.instrumentId), same timeframe. */
  aux?: Map<number, Candle[]>;
  /** Entries already taken today (enforces maxTradesPerDay). */
  tradesToday?: number;
  /** OPTIONS strategies: the contract that would be bought and its premium candles (same timeframe). */
  option?: { ref: OptionLegRef; candles: Candle[] } | null;
  /** Higher-timeframe (15m) candles of the same instrument; only those closed at `now` are used. */
  htf?: Candle[];
  breadth?: BreadthSnapshot | null;
  quote?: MarketQuote | null;
}

const RUPEES = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const rs = (paise: number) => `₹${RUPEES.format(paise / 100)}`;
const minutesOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

function runRules(rules: RuleConfig[], ctx: RuleContext): RuleResult[] {
  return rules.map((rule, index) => ({
    id: rule.id ?? `${rule.type}#${index + 1}`, type: rule.type, weight: rule.weight, required: rule.required,
    ...evaluateRule(rule, ctx)
  }));
}

export function evaluateStrategy(config: StrategyConfig, input: EvaluationInput): StrategyEvaluation {
  const { now, mode } = input;
  const size = config.timeframe;
  const candles = closedCandles(input.candles, size, now);
  const aux = new Map([...(input.aux ?? new Map<number, Candle[]>())].map(([id, list]) => [id, closedCandles(list, size, now)]));
  const option = input.option ? { ref: input.option.ref, candles: closedCandles(input.option.candles, size, now) } : null;
  const last = candles.at(-1) ?? null;
  const lastClose = last ? candleCloseTime(last, size) : null;
  const required = strategyCandlesRequired(config);

  // ── Freshness ──
  const stale: string[] = [];
  const incomplete: string[] = [];
  if (candles.length < required) incomplete.push(`Need ${required} closed ${size} candles for warm-up, have ${candles.length}`);
  if (mode === 'LIVE') {
    if (!isRegularSession(now)) stale.push('Market closed (outside 09:15–15:30 IST, Mon–Fri)');
    if (!input.tick) stale.push('No live tick for this instrument — subscribe it on the stream');
    else if (isTickStale(input.tick, now)) stale.push('Live tick is stale (no trade/receive within 15 s)');
    if (lastClose != null) {
      const lag = now - lastClose;
      if (size === '1d' ? lag > DAILY_MAX_AGE_MS : lag > CANDLE_MS[size] + CANDLE_GRACE_MS) stale.push(`Last closed candle ended ${Math.round(lag / 60_000)} min ago`);
    }
  }
  const freshness: StrategyEvaluation['freshness'] = {
    status: stale.length ? 'STALE' : incomplete.length ? 'INCOMPLETE' : 'FRESH',
    reasons: [...stale, ...incomplete],
    lastTickTime: input.tick ? input.tick.lastTradeTime ?? input.tick.receivedAt : null,
    candlesAvailable: candles.length,
    candlesRequired: required
  };

  // ── Rules ──
  const ctx: RuleContext = { candles, timeframe: size, mode, aux, orderFlow: input.orderFlow ?? null, option,
    htf: input.htf ? closedCandles(input.htf, '15m', now) : undefined, breadth: input.breadth ?? null, quote: input.quote ?? input.tick?.quote ?? null };
  const rules = runRules(config.entry.rules, ctx);
  const exitRules = runRules(config.exit.rules, ctx);
  const totalWeight = rules.reduce((s, r) => s + r.weight, 0);
  const score = Math.round(rules.filter(r => r.status === 'PASS').reduce((s, r) => s + r.weight, 0) / totalWeight * 1000) / 10;
  const entryMet = config.entry.logic === 'ALL'
    ? rules.every(r => r.status === 'PASS')
    : score >= config.entry.minScore && rules.every(r => !r.required || r.status === 'PASS');

  // ── Window & limits ── (HISTORICAL daily candles decide at the close, so the intraday window does not apply)
  const t = istMinutes(now);
  const windowApplies = !(mode === 'HISTORICAL' && size === '1d');
  const inWindow = !windowApplies || (t >= minutesOf(config.timeWindow.start) && t < minutesOf(config.timeWindow.end));
  const afterSquareOff = windowApplies && t >= minutesOf(config.timeWindow.squareOff);

  const blockedBy = [...freshness.reasons];
  const noData = rules.filter(r => r.status === 'NO_DATA');
  if (noData.length) blockedBy.push(`Incomplete data: ${noData.map(r => `${r.label} (${r.reason})`).join('; ')}`);
  if (!inWindow) blockedBy.push(`Outside entry window ${config.timeWindow.start}–${config.timeWindow.end} IST`);
  if ((input.tradesToday ?? 0) >= config.maxTradesPerDay) blockedBy.push(`Max trades per day reached (${config.maxTradesPerDay})`);

  // ── Levels ── on the option premium when an option is being bought (always long premium), else on the signal instrument.
  const optLast = config.instrument.trade.segment === 'OPTIONS' ? option?.candles.at(-1) ?? null : null;
  const levelsOn: StrategyEvaluation['levelsOn'] = optLast ? 'OPTION' : 'SIGNAL';
  let levels: StrategyEvaluation['levels'] = null;
  const refCandle = optLast ?? last;
  if (refCandle) {
    const ref = refCandle.close;
    const sign = levelsOn === 'OPTION' || config.direction === 'BULLISH' ? 1 : -1;
    let stopPrice: number | null;
    if (config.stopLoss.type === 'STRUCTURE') {
      // Just beyond the level the passing setup rule identified on the same instrument (hammer low, premium low, …).
      const level = rules.find(r => r.status === 'PASS' && r.level != null && r.levelOn === levelsOn)?.level;
      stopPrice = level == null ? null : level - sign * level * config.stopLoss.value / 100;
      if (entryMet && stopPrice == null) blockedBy.push(`No structure level for the stop on the ${levelsOn === 'OPTION' ? 'premium' : 'signal instrument'}`);
      else if (entryMet && stopPrice != null && sign * (ref - stopPrice) <= 0) blockedBy.push(`Structure stop ${rs(stopPrice)} is not ${sign > 0 ? 'below' : 'above'} the reference ${rs(ref)}`);
    } else {
      stopPrice = ref - sign * (config.stopLoss.type === 'PERCENT' ? ref * config.stopLoss.value / 100 : config.stopLoss.value * 100);
    }
    if (stopPrice != null && sign * (ref - stopPrice) > 0) {
      const stopDist = sign * (ref - stopPrice);
      const targetDist = config.target.type === 'PERCENT' ? ref * config.target.value / 100 : config.target.type === 'POINTS' ? config.target.value * 100 : stopDist * config.target.value;
      levels = { reference: ref, stopLoss: Math.round(stopPrice), target: Math.round(ref + sign * targetDist) };
    }
  }

  const signal = entryMet && blockedBy.length === 0 && levels ? config.direction : 'NEUTRAL';

  let invalidation: string;
  if (signal !== 'NEUTRAL' && levels) {
    const ruleInvalidations = rules.filter(r => r.status === 'PASS' && r.invalidation).map(r => r.invalidation!);
    const stopText = levelsOn === 'OPTION'
      ? `Premium at or below stop ${rs(levels.stopLoss)}`
      : `Price ${config.direction === 'BULLISH' ? 'at or below' : 'at or above'} stop ${rs(levels.stopLoss)}`;
    invalidation = [stopText, ...ruleInvalidations].join('; or ');
  } else if (blockedBy.length) invalidation = `No signal: ${blockedBy[0]}`;
  else invalidation = `Entry not confirmed: ${rules.filter(r => r.status !== 'PASS').map(r => r.label).join(', ')}`;

  return {
    strategyId: input.strategyId ?? null, strategyName: config.name, instrumentId: config.instrument.underlyingId,
    timeframe: size, direction: config.direction, mode, signal, score,
    logic: config.entry.logic, minScore: config.entry.logic === 'ALL' ? 100 : config.entry.minScore,
    rules, exit: { triggered: exitRules.some(r => r.status === 'PASS'), rules: exitRules },
    evaluatedAt: now, candleTime: last?.timestamp ?? null, candleCloseTime: lastClose, signalClose: last?.close ?? null,
    freshness, window: { inWindow, start: config.timeWindow.start, end: config.timeWindow.end, squareOff: config.timeWindow.squareOff, afterSquareOff },
    blockedBy, option: option?.ref ?? null, levelsOn, levels, invalidation
  };
}
