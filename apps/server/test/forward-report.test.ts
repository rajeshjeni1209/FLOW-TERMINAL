import { describe, expect, it } from 'vitest';
import type { ForwardEvent, ForwardOutcome, ForwardSignal, SimTrade } from '@flow/shared';
import { ForwardRunner } from '../src/forward/runner.js';
import { compareWithBacktest, dataStats, summarizeSignals } from '../src/forward/report.js';

const IST = (h: number, m: number, s = 0) => Date.UTC(2026, 0, 12, h, m, s) - 19_800_000; // Mon 12 Jan, IST wall clock

describe('ForwardRunner candle boundaries', () => {
  const cfg = { timeframe: '2m' as const };
  it('evaluates the latest 2m candle that closed at least 4 s ago, aligned to 09:15', () => {
    expect(ForwardRunner.latestClosedBoundary(IST(10, 15, 5), cfg)).toBe(IST(10, 15));
    expect(ForwardRunner.latestClosedBoundary(IST(10, 15, 2), cfg)).toBe(IST(10, 13));
    expect(ForwardRunner.latestClosedBoundary(IST(9, 17, 3), cfg)).toBeNull();
    expect(ForwardRunner.latestClosedBoundary(IST(9, 17, 5), cfg)).toBe(IST(9, 17));
  });
  it('never goes past the session end', () => {
    expect(ForwardRunner.latestClosedBoundary(IST(15, 45), cfg)).toBe(IST(15, 29));
    expect(ForwardRunner.latestClosedBoundary(IST(15, 45), { timeframe: '5m' })).toBe(IST(15, 30));
  });
});

const outcome = (exit: ForwardOutcome['exit'], resultR: number | null, after: (number | null)[] = [null, null, null]): ForwardOutcome => ({
  updatedAt: 0, final: exit !== 'OPEN', entryTime: 0, entryPrice: 0, exitTime: 0, exitPrice: 0, exit, points: null, resultR, mfeR: null, maeR: null,
  after: after.map((moveR, i) => ({ minutes: [5, 15, 30][i], price: null, move: null, moveR, premium: null, premiumChange: moveR == null ? null : moveR * 100 }))
});
const signal = (signalTime: number, o: ForwardOutcome | null, overlap = false): ForwardSignal => ({
  id: signalTime, strategyId: 1, instrumentId: 1, tradeDate: '2026-01-12', candleTime: signalTime - 120_000, signalTime, evaluatedAt: signalTime + 5000,
  latencyMs: 5000, direction: 'BEARISH', score: 100, overlap, outcome: o, status: o?.final ? 'CLOSED' : 'OPEN',
  snapshot: { strategyName: 's', timeframe: '2m', direction: 'BEARISH', reference: 0, levelReference: 0, levelsOn: 'SIGNAL', stopLoss: null, target: null, ltp: null, tickTime: null, option: null, rules: [], invalidation: '' }
});

describe('forward report helpers', () => {
  const signals = [
    signal(IST(10, 15), outcome('TARGET', 3, [0.5, 1, 2])),
    signal(IST(10, 21), outcome('OPEN', null), true),           // overlapping: not counted
    signal(IST(11, 1), outcome('STOP', -1, [-0.5, -1, null])),
    signal(IST(13, 33), outcome('SQUARE_OFF', 0.4, [0.1, null, null]))
  ];
  it('summarises counted signals, outcomes and average moves', () => {
    const s = summarizeSignals(signals);
    expect(s.signals).toEqual({ total: 4, counted: 3, overlapping: 1, duplicatesRejected: 0 });
    expect(s.outcomes).toMatchObject({ target: 1, stop: 1, squareOff: 1, open: 0, winRate: 2 / 3, sumR: 2.4 });
    expect(s.avgMoveR.m5).toBeCloseTo(0.0333, 3);
    expect(s.avgMoveR.m30).toBe(2);
    expect(s.avgPremiumChange.m15).toBe(0);
  });
  it('matches live signals with the same-day backtest by signal time', () => {
    const trades = [{ signalTime: IST(10, 15), rMultiple: 3 }, { signalTime: IST(12, 5), rMultiple: -1 }] as SimTrade[];
    expect(compareWithBacktest(signals, trades)).toMatchObject({ signals: 2, matched: 1, missed: ['12:05'], extra: ['11:01', '13:33'], sumR: 2, avgR: 1 });
  });
  it('computes data-quality and latency stats from events', () => {
    const ev = (type: ForwardEvent['type'], details: Record<string, unknown> = {}): ForwardEvent => ({ id: 0, time: 0, tradeDate: '2026-01-12', type, strategyId: 1, details });
    const d = dataStats([ev('EVALUATED', { latencyMs: 4000, tickAgeMs: 300 }), ev('EVALUATED', { latencyMs: 8000, tickAgeMs: 900 }), ev('STALE'),
      ev('MISSED_EVALUATION', { candles: 3 }), ev('WS_DISCONNECTED'), ev('WS_CONNECTED'), ev('WS_CONNECTED')]);
    expect(d).toMatchObject({ evaluations: 2, staleEvaluations: 1, missedEvaluations: 3, wsDisconnects: 1, wsConnects: 2, errors: 0,
      latencyMs: { avg: 6000, max: 8000 }, tickAgeMs: { avg: 600, p95: 900 } });
  });
});
