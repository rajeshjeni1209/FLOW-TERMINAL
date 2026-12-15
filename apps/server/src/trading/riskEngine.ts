import { istDayKey } from '@flow/shared';
import { sqliteDb } from '../db/database.js';
import { audit } from './settings.js';
import type { EntryDecision, RiskSettings, RiskState, RuleCheck, TradingMode } from './types.js';

/*
 * Risk engine — pure rules over a ledger state; the same functions run in BACKTEST, PAPER, APPROVAL and LIVE.
 * Hard rules: no averaging down / adding to a position, no martingale (size never depends on past losses beyond
 * the equity-based risk %), never widen a stop.
 */

export function initialState(mode: TradingMode, settings: RiskSettings, date: string): RiskState {
  return { mode, tradingDate: date, startOfDayEquity: settings.capital, realizedToday: 0, tradesToday: 0, consecutiveLosses: 0,
    equity: settings.capital, peakEquity: settings.capital, dayStopped: null, locked: null, updatedAt: Date.now() };
}

/** Rolls daily counters at a new IST trading date. Equity, peak, loss streak and the drawdown lock carry over. */
export function rollDay(state: RiskState, date: string): RiskState {
  if (state.tradingDate === date) return state;
  return { ...state, tradingDate: date, startOfDayEquity: state.equity, realizedToday: 0, tradesToday: 0, dayStopped: null, updatedAt: Date.now() };
}

export const riskAmount = (state: RiskState, settings: RiskSettings) => Math.max(0, state.equity) * settings.riskPerTradePct / 100;
export const dailyLossLimit = (state: RiskState, settings: RiskSettings) => state.startOfDayEquity * settings.maxDailyLossPct / 100;

/**
 * May a NEW entry be opened? Every rule is evaluated and reported (for the signal checklist), not just the first failure.
 * `openLoss` is the current unrealised P&L of open positions (rupees, negative = loss).
 */
export function canEnter(state: RiskState, settings: RiskSettings, ctx: {
  openPositions: number; hasPositionInInstrument: boolean; openPnl: number; now: number;
}): EntryDecision {
  const lossToday = -(state.realizedToday + Math.min(0, ctx.openPnl));
  const limit = dailyLossLimit(state, settings);
  const checks: RuleCheck[] = [
    { rule: 'Drawdown lock', ok: !state.locked, detail: state.locked ?? `Equity ₹${state.equity.toFixed(2)}, peak ₹${state.peakEquity.toFixed(2)}` },
    { rule: 'Day not stopped', ok: !state.dayStopped, detail: state.dayStopped ?? 'Trading allowed today' },
    { rule: 'Daily loss limit', ok: lossToday < limit, detail: `Loss today ₹${Math.max(0, lossToday).toFixed(2)} of ₹${limit.toFixed(2)} (${settings.maxDailyLossPct}%)` },
    { rule: 'Trades per day', ok: state.tradesToday < settings.maxTradesPerDay, detail: `${state.tradesToday} of ${settings.maxTradesPerDay}` },
    { rule: 'Open positions', ok: ctx.openPositions < settings.maxOpenPositions, detail: `${ctx.openPositions} of ${settings.maxOpenPositions}` },
    { rule: 'Losing streak', ok: state.consecutiveLosses < settings.maxConsecutiveLosses, detail: `${state.consecutiveLosses} loss(es) in a row (stop at ${settings.maxConsecutiveLosses})` },
    { rule: 'No averaging / adding', ok: !ctx.hasPositionInInstrument, detail: ctx.hasPositionInInstrument ? 'Already holding this instrument' : 'No position in this instrument' },
    { rule: 'Trading day', ok: state.tradingDate === istDayKey(ctx.now), detail: `Ledger day ${state.tradingDate}` }
  ];
  return { allowed: checks.every(c => c.ok), checks };
}

/**
 * Books a closed trade (net P&L after charges) and applies the day-stop and drawdown-lock rules.
 * A drawdown lock forces the mode back to PAPER until the user resets it.
 */
export function applyClosedTrade(state: RiskState, settings: RiskSettings, netPnl: number): RiskState {
  const equity = state.equity + netPnl;
  const next: RiskState = {
    ...state, equity, peakEquity: Math.max(state.peakEquity, equity), realizedToday: state.realizedToday + netPnl,
    consecutiveLosses: netPnl < 0 ? state.consecutiveLosses + 1 : netPnl > 0 ? 0 : state.consecutiveLosses, updatedAt: Date.now()
  };
  const limit = dailyLossLimit(next, settings);
  if (!next.dayStopped && -next.realizedToday >= limit) next.dayStopped = `Daily loss ₹${(-next.realizedToday).toFixed(2)} reached the ${settings.maxDailyLossPct}% limit (₹${limit.toFixed(2)})`;
  if (!next.dayStopped && next.consecutiveLosses >= settings.maxConsecutiveLosses) next.dayStopped = `${next.consecutiveLosses} losing trades in a row`;
  const dd = next.peakEquity > 0 ? (next.peakEquity - next.equity) / next.peakEquity * 100 : 0;
  if (!next.locked && dd >= settings.maxDrawdownPct) {
    next.locked = `Drawdown ${dd.toFixed(1)}% from peak ₹${next.peakEquity.toFixed(2)} reached the ${settings.maxDrawdownPct}% limit — back to PAPER until reset`;
    if (next.mode === 'LIVE' || next.mode === 'APPROVAL') next.mode = 'PAPER';
  }
  return next;
}

/** Counts a new entry against today's limit (call when an entry is filled). */
export const applyEntry = (state: RiskState): RiskState => ({ ...state, tradesToday: state.tradesToday + 1, updatedAt: Date.now() });

/** A stop may only move in the trade's favour (or stay). Widening is refused. */
export function checkStopUpdate(direction: 'BUY' | 'SELL', currentStop: number, newStop: number): RuleCheck {
  const widens = direction === 'BUY' ? newStop < currentStop : newStop > currentStop;
  return { rule: 'Never widen a stop', ok: !widens, detail: widens ? `Refused: ${currentStop} → ${newStop} moves the stop away from price` : 'Stop unchanged or tightened' };
}

// ── Persistence (PAPER / APPROVAL / LIVE ledgers; BACKTEST stays in memory) ──

export class RiskStore {
  load(mode: TradingMode, settings: RiskSettings, now = Date.now()): RiskState {
    const row = sqliteDb.prepare(`SELECT state_json FROM risk_state WHERE mode=?`).get(mode) as { state_json: string } | undefined;
    const state = row ? JSON.parse(row.state_json) as RiskState : initialState(mode, settings, istDayKey(now));
    return rollDay(state, istDayKey(now));
  }

  save(state: RiskState): void {
    sqliteDb.prepare(`INSERT INTO risk_state(mode, state_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(mode) DO UPDATE SET state_json=excluded.state_json, updated_at=excluded.updated_at`)
      .run(state.mode, JSON.stringify(state), Date.now());
  }

  /** Only the user can clear a drawdown lock; the reset re-bases the peak at current equity and is audited. */
  resetLock(mode: TradingMode, settings: RiskSettings, by: string): RiskState {
    const s = this.load(mode, settings);
    const next = { ...s, locked: null, peakEquity: s.equity, updatedAt: Date.now() };
    this.save(next);
    audit('DRAWDOWN_LOCK_RESET', { by, previousLock: s.locked, equity: s.equity }, mode);
    return next;
  }
}
