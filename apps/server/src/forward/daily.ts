import { CHARGE_PRESETS } from '../backtest/charges.js';
import type { BacktestService } from '../backtest/service.js';
import { StrategyRepository } from '../strategy/repository.js';
import type { ForwardReport } from '@flow/shared';
import { compareWithBacktest, dataStats, summarizeSignals } from './report.js';
import { ForwardRepository } from './repository.js';

/**
 * Daily forward-test report for one strategy. With `compare`, the same day is backtested on finalised Sahi
 * candles (synced now; no charges/slippage, so both sides use identical conventions) and matched signal-by-signal.
 */
export async function buildDailyReport(backtests: BacktestService, date: string, strategyId: number, compare: boolean): Promise<ForwardReport> {
  const strategy = new StrategyRepository().get(strategyId);
  if (!strategy) throw new Error('Strategy not found');
  const repo = new ForwardRepository();
  const signals = repo.signals(date, strategyId);
  const events = repo.events(date, strategyId);
  const summary = summarizeSignals(signals);
  summary.signals.duplicatesRejected = events.filter(e => e.type === 'DUPLICATE_SIGNAL').length;

  let backtest: ForwardReport['backtest'] = null;
  const notes: string[] = [];
  if (compare) {
    const run = await backtests.run({
      config: strategy.config, strategyId,
      settings: { from: date, to: date, slippagePct: 0, charges: CHARGE_PRESETS.NONE, sizing: { mode: 'FIXED', quantity: 1 } }, sync: true
    });
    backtest = compareWithBacktest(signals, run.trades);
    notes.push(...run.warnings.filter(w => !w.startsWith('Charges are approximations')));
  }
  const data = dataStats(events);
  if (!data.evaluations) notes.push('No live evaluations recorded for this day (forward test off, server not running, or market closed).');
  if (data.staleEvaluations) notes.push(`${data.staleEvaluations} evaluation(s) had stale or incomplete data — no signal can fire on those.`);
  notes.push('Signal-only simulation: no orders were sent. Outcomes use the backtest conventions on real candles; option premiums are as traded on Sahi.');
  return { date, strategyId, strategyName: strategy.name, mode: 'LIVE', ...summary, backtest, data, notes };
}
