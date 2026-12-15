import { istMinutes, type ForwardEvent, type ForwardReport, type ForwardSignal, type SimTrade } from '@flow/shared';

const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const hhmm = (ms: number) => { const m = istMinutes(ms); return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };

/** Signal and outcome statistics. Overlapping signals (fired while an earlier one was still open) are not counted as trades. */
export function summarizeSignals(signals: ForwardSignal[]): Pick<ForwardReport, 'signals' | 'outcomes' | 'avgMoveR' | 'avgPremiumChange'> {
  const counted = signals.filter(s => !s.overlap);
  const outcomes = counted.map(s => s.outcome).filter((o): o is NonNullable<ForwardSignal['outcome']> => o != null);
  const done = outcomes.filter(o => o.exit !== 'OPEN' && o.exit !== 'NO_ENTRY' && o.resultR != null);
  const at = (i: number, f: (a: NonNullable<ForwardSignal['outcome']>['after'][number]) => number | null) =>
    avg(outcomes.map(o => o.after[i] ? f(o.after[i]) : null).filter((x): x is number => x != null));
  const sumR = done.reduce((s, o) => s + (o.resultR ?? 0), 0);
  return {
    signals: { total: signals.length, counted: counted.length, overlapping: signals.length - counted.length, duplicatesRejected: 0 },
    outcomes: {
      target: outcomes.filter(o => o.exit === 'TARGET').length, stop: outcomes.filter(o => o.exit === 'STOP').length,
      squareOff: outcomes.filter(o => o.exit === 'SQUARE_OFF').length, open: outcomes.filter(o => o.exit === 'OPEN').length,
      noEntry: outcomes.filter(o => o.exit === 'NO_ENTRY').length,
      winRate: done.length ? done.filter(o => (o.resultR ?? 0) > 0).length / done.length : null, sumR, avgR: done.length ? sumR / done.length : null
    },
    avgMoveR: { m5: at(0, a => a.moveR), m15: at(1, a => a.moveR), m30: at(2, a => a.moveR) },
    avgPremiumChange: { m5: at(0, a => a.premiumChange), m15: at(1, a => a.premiumChange), m30: at(2, a => a.premiumChange) }
  };
}

/** Live vs backtest for the same day, matched on the signal candle's close time. */
export function compareWithBacktest(live: ForwardSignal[], trades: SimTrade[]): NonNullable<ForwardReport['backtest']> {
  const liveTimes = new Set(live.filter(s => !s.overlap).map(s => s.signalTime));
  const btTimes = new Set(trades.map(t => t.signalTime));
  const rs = trades.map(t => t.rMultiple).filter((r): r is number => r != null);
  return {
    signals: btTimes.size,
    matched: [...liveTimes].filter(t => btTimes.has(t)).length,
    missed: [...btTimes].filter(t => !liveTimes.has(t)).sort((a, b) => a - b).map(hhmm),
    extra: [...liveTimes].filter(t => !btTimes.has(t)).sort((a, b) => a - b).map(hhmm),
    sumR: rs.reduce((a, b) => a + b, 0), avgR: avg(rs),
    note: 'Backtest of the same day on finalised Sahi candles (no charges, no slippage, same conventions). Missed = backtest-only signals, extra = live-only.'
  };
}

/** Data-quality and latency figures from the day's events. */
export function dataStats(events: ForwardEvent[]): ForwardReport['data'] {
  const evals = events.filter(e => e.type === 'EVALUATED');
  const latency = evals.map(e => Number(e.details.latencyMs)).filter(Number.isFinite);
  const ages = evals.map(e => e.details.tickAgeMs).filter((x): x is number => typeof x === 'number').sort((a, b) => a - b);
  return {
    evaluations: evals.length,
    staleEvaluations: events.filter(e => e.type === 'STALE').length,
    missedEvaluations: events.filter(e => e.type === 'MISSED_EVALUATION').reduce((s, e) => s + Number(e.details.candles ?? 1), 0),
    wsDisconnects: events.filter(e => e.type === 'WS_DISCONNECTED').length,
    wsConnects: events.filter(e => e.type === 'WS_CONNECTED').length,
    errors: events.filter(e => e.type === 'ERROR').length,
    latencyMs: { avg: avg(latency), max: latency.length ? Math.max(...latency) : null },
    tickAgeMs: { avg: avg(ages), p95: ages.length ? ages[Math.min(ages.length - 1, Math.floor(ages.length * 0.95))] : null }
  };
}
