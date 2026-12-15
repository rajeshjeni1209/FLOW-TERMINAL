import { istTimeOnDay, type Candle, type CandleSize, type ForwardOutcome, type MoveAfter, type StrategyConfig } from '@flow/shared';
import { aggregateMinutes } from '../infrastructure/candleAggregation.js';
import { CANDLE_MS } from '../strategy/engine.js';

export const AFTER_MINUTES = [5, 15, 30] as const;
const MINUTE = 60_000;

export interface OutcomeInput {
  config: Pick<StrategyConfig, 'direction' | 'timeframe' | 'stopLoss' | 'target' | 'timeWindow'>;
  /** Close time of the signal candle. */
  signalTime: number;
  /** Signal-instrument close of the signal candle (basis for the 5/15/30-minute moves). */
  reference: number;
  /** Reference for stop/target distances on `levelsOn` (premium for option legs). Defaults to `reference`. */
  levelReference?: number | null;
  levelsOn: 'SIGNAL' | 'OPTION';
  stopLoss: number | null;
  target: number | null;
  /** Real 1-minute candles of the signal instrument from the signal onwards (same session). */
  minutes: Candle[];
  /** Real 1-minute candles of the option (strategy leg or shadow) and its premium at the signal. */
  optionMinutes?: Candle[];
  optionAtSignal?: number | null;
  now: number;
}

const rows = (c: Candle[]) => c.map(x => [x.timestamp, x.open, x.high, x.low, x.close, x.volume]);
const fromRows = (r: number[][]): Candle[] => r.map(x => ({ timestamp: x[0], open: x[1], high: x[2], low: x[3], close: x[4], volume: x[5] }));

/** Strategy-timeframe candles from real 1m candles (aligned to 09:15 IST, complete windows only). */
export function toTimeframe(minutes: Candle[], size: CandleSize): Candle[] {
  if (size === '1m') return [...minutes].sort((a, b) => a.timestamp - b.timestamp);
  if (size === '1d') throw new Error('Forward outcomes are intraday only');
  return fromRows(aggregateMinutes(rows(minutes), CANDLE_MS[size] / MINUTE));
}

/** Close of the 1m candle that closes exactly at `time`, or null if that minute has not closed / is missing. */
function closeAt(minutes: Candle[], time: number, now: number): number | null {
  if (time > now) return null;
  return minutes.find(c => c.timestamp + MINUTE === time)?.close ?? null;
}

/**
 * Outcome of one live signal using the backtest's conventions, so live and backtest results are comparable:
 * entry at the next candle's open; a STRUCTURE stop stays absolute, other stops keep their distance from the fill;
 * R-multiple targets are re-based on the fill; stop assumed first when a candle touches both; square-off at the
 * configured time. Options (levelsOn OPTION) are simulated on the premium (always bought).
 */
export function computeOutcome(input: OutcomeInput): ForwardOutcome {
  const { config, signalTime, reference, levelsOn, now } = input;
  const onOption = levelsOn === 'OPTION';
  const sign = onOption || config.direction === 'BULLISH' ? 1 : -1;
  const moveSign = config.direction === 'BULLISH' ? 1 : -1;
  const signalRisk = !onOption && input.stopLoss != null ? Math.abs(reference - input.stopLoss) : null;

  const after: MoveAfter[] = AFTER_MINUTES.map(minutes => {
    const t = signalTime + minutes * MINUTE;
    const price = closeAt(input.minutes, t, now);
    const premium = input.optionMinutes ? closeAt(input.optionMinutes, t, now) : null;
    const move = price == null ? null : moveSign * (price - reference);
    return {
      minutes, price, move, moveR: move != null && signalRisk ? move / signalRisk : null,
      premium, premiumChange: premium != null && input.optionAtSignal != null ? premium - input.optionAtSignal : null
    };
  });

  const series = toTimeframe((onOption ? input.optionMinutes ?? [] : input.minutes).filter(c => c.timestamp >= signalTime), config.timeframe);
  const squareOffAt = istTimeOnDay(signalTime, config.timeWindow.squareOff);
  const base: ForwardOutcome = { updatedAt: now, final: false, after, entryTime: null, entryPrice: null, exitTime: null, exitPrice: null, exit: 'OPEN', points: null, resultR: null, mfeR: null, maeR: null };
  const entryBar = series[0];
  const stopRef = input.stopLoss; const targetRef = input.target;
  if (!entryBar || stopRef == null || targetRef == null) {
    const sessionOver = now >= squareOffAt;
    return { ...base, final: sessionOver, exit: sessionOver ? 'NO_ENTRY' : 'OPEN' };
  }
  const entry = entryBar.open;
  const structural = config.stopLoss.type === 'STRUCTURE';
  const levelRef = input.levelReference ?? reference;
  const stop = structural ? stopRef : entry - sign * Math.abs(levelRef - stopRef);
  const risk = sign * (entry - stop);
  if (risk <= 0) return { ...base, final: true, entryTime: entryBar.timestamp, entryPrice: entry, exit: 'NO_ENTRY' };
  const target = config.target.type === 'R_MULTIPLE' ? entry + sign * config.target.value * risk : entry + sign * Math.abs(targetRef - levelRef);

  let best = entry; let worst = entry;
  const finish = (exitTime: number, exitPrice: number, exit: ForwardOutcome['exit'], final: boolean): ForwardOutcome => {
    const points = sign * (exitPrice - entry);
    return { ...base, final, entryTime: entryBar.timestamp, entryPrice: entry, exitTime, exitPrice, exit, points, resultR: points / risk,
      mfeR: sign * (best - entry) / risk, maeR: sign * (worst - entry) / risk };
  };

  for (const bar of series) {
    const closeTime = bar.timestamp + CANDLE_MS[config.timeframe];
    if (closeTime > now) break; // only closed candles
    const stopAtOpen = sign > 0 ? bar.open <= stop : bar.open >= stop;
    const targetAtOpen = sign > 0 ? bar.open >= target : bar.open <= target;
    if (stopAtOpen) return finish(bar.timestamp, bar.open, 'STOP', true);
    if (targetAtOpen) return finish(bar.timestamp, bar.open, 'TARGET', true);
    best = sign > 0 ? Math.max(best, bar.high) : Math.min(best, bar.low);
    worst = sign > 0 ? Math.min(worst, bar.low) : Math.max(worst, bar.high);
    if (sign > 0 ? bar.low <= stop : bar.high >= stop) return finish(bar.timestamp, stop, 'STOP', true);
    if (sign > 0 ? bar.high >= target : bar.low <= target) return finish(bar.timestamp, target, 'TARGET', true);
    if (closeTime >= squareOffAt) return finish(closeTime, bar.close, 'SQUARE_OFF', true);
  }
  const lastClosed = [...series].reverse().find(b => b.timestamp + CANDLE_MS[config.timeframe] <= now);
  if (now >= squareOffAt && lastClosed) return finish(lastClosed.timestamp + CANDLE_MS[config.timeframe], lastClosed.close, 'SQUARE_OFF', true);
  // Still running: report the mark-to-market so far.
  const open = lastClosed ? finish(lastClosed.timestamp + CANDLE_MS[config.timeframe], lastClosed.close, 'OPEN', false) : { ...base, entryTime: entryBar.timestamp, entryPrice: entry };
  return { ...open, exitTime: null, exitPrice: null };
}
