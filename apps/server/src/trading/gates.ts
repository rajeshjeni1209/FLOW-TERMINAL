import type { BacktestSummary } from '@flow/shared';
import type { RuleCheck } from './types.js';

/** LIVE gates exactly as specified by the user. Never loosened in code; LIVE stays locked unless every check passes. */
export const LIVE_GATES = { minTestTrades: 100, minProfitFactor: 1.3, maxDrawdownPct: 15, minPaperDays: 30 } as const;

export function evaluateGates(test: { summary: BacktestSummary; maxDrawdownPct: number } | null,
  paper: { tradingDays: number; expectancy: number | null } | null): { open: boolean; checks: RuleCheck[] } {
  const s = test?.summary;
  const checks: RuleCheck[] = [
    { rule: `≥ ${LIVE_GATES.minTestTrades} trades in the unseen 30%`, ok: !!s && s.trades >= LIVE_GATES.minTestTrades, detail: s ? `${s.trades} trades` : 'No unseen-data test yet' },
    { rule: 'Positive expectancy after charges (unseen data)', ok: !!s && (s.expectancy ?? 0) > 0, detail: s?.expectancy == null ? '—' : `₹${s.expectancy.toFixed(2)} per trade` },
    { rule: `Profit factor ≥ ${LIVE_GATES.minProfitFactor} (unseen data)`, ok: !!s && (s.profitFactor ?? 0) >= LIVE_GATES.minProfitFactor, detail: s?.profitFactor == null ? '—' : s.profitFactor.toFixed(2) },
    { rule: `Max drawdown < ${LIVE_GATES.maxDrawdownPct}% (unseen data)`, ok: !!test && test.maxDrawdownPct < LIVE_GATES.maxDrawdownPct, detail: test ? `${test.maxDrawdownPct.toFixed(1)}%` : '—' },
    { rule: `${LIVE_GATES.minPaperDays} trading days of PAPER with positive expectancy`, ok: !!paper && paper.tradingDays >= LIVE_GATES.minPaperDays && (paper.expectancy ?? 0) > 0,
      detail: paper ? `${paper.tradingDays} day(s), expectancy ${paper.expectancy == null ? '—' : `₹${paper.expectancy.toFixed(2)}`}` : 'Paper trading not started' }
  ];
  return { open: checks.every(c => c.ok), checks };
}
