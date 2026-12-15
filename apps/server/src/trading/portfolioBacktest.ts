import { istDayKey, istMinutes, istTimeOnDay, type Candle, type SimTrade, type StrategyConfig, type StrategyEvaluation } from '@flow/shared';
import { roundTripCharges } from '../backtest/charges.js';
import { summarize } from '../backtest/metrics.js';
import { evaluateStrategy, strategyLookbackCandles } from '../strategy/engine.js';
import type { BreadthSnapshot } from '../strategy/rules.js';
import { applyClosedTrade, applyEntry, canEnter, initialState, riskAmount, rollDay } from './riskEngine.js';
import { sizePosition } from './sizing.js';
import type { RiskSettings, RiskState, RuleCheck } from './types.js';
import type { UniverseStock } from './universe.js';

/*
 * Portfolio backtest for the auto-trading engine: one ledger across the whole universe, the same strategy rules,
 * risk engine and sizing as PAPER/LIVE. No look-ahead: decisions at each 5m candle CLOSE with closed candles only
 * (15m trend from closed 15m candles, breadth from closes up to that moment); entries fill at the NEXT candle open;
 * if a candle touches both stop and target it is a LOSS; forced square-off at 15:10; real charges and slippage.
 */

const M5 = 300_000;
const M15 = 900_000;

export interface AutoSignalLog {
  time: number; symbol: string; side: 'BUY' | 'SELL';
  outcome: 'TRADED' | 'SKIPPED';
  reason: string;
  rules: { rule: string; status: string; reason: string }[];
  risk?: RuleCheck[];
}

export interface AutoTrade extends SimTrade { symbol: string; side: 'BUY' | 'SELL' }

export interface PortfolioResult {
  from: string; to: string;
  trades: AutoTrade[];
  signals: AutoSignalLog[];
  summary: ReturnType<typeof summarize>['summary'];
  equityStart: number; equityEnd: number;
  maxDrawdownPct: number;
  sessions: number;
  ledger: RiskState;
}

/** Number of 15m candles closed at `time` (binary search; candles ascending). */
function closedCount(htf: Candle[], time: number): number {
  let lo = 0; let hi = htf.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (htf[mid].timestamp + M15 <= time) lo = mid + 1; else hi = mid; }
  return lo;
}

interface Series { stock: UniverseStock; candles: Candle[]; index: Map<number, number>; htf: Candle[]; volAvg: (number | null)[] }

/** 15m candles from 5m (aligned to 09:15 IST; only complete 3-candle windows). */
export function to15m(c5: Candle[]): Candle[] {
  const groups = new Map<number, Candle[]>();
  for (const c of c5) {
    const start = istTimeOnDay(c.timestamp, '09:15');
    const key = start + Math.floor((c.timestamp - start) / M15) * M15;
    const g = groups.get(key) ?? []; g.push(c); groups.set(key, g);
  }
  return [...groups.entries()].filter(([, g]) => g.length === 3).sort((a, b) => a[0] - b[0])
    .map(([t, g]) => ({ timestamp: t, open: g[0].open, high: Math.max(...g.map(x => x.high)), low: Math.min(...g.map(x => x.low)), close: g[2].close, volume: g.reduce((s, x) => s + x.volume, 0) }));
}

/** Breadth snapshot for every timeline timestamp, using closes of candles that opened at or before it (closed by its close). */
export function breadthTimeline(series: Series[], timeline: number[]): Map<number, Map<string, { up: number; down: number; total: number }> & { market?: { up: number; down: number; total: number } }> {
  const last = new Map<number, number>(); const prev = new Map<number, number>(); const lastDay = new Map<number, string>();
  const out = new Map();
  for (const ts of timeline) {
    const day = istDayKey(ts);
    const bySector = new Map<string, { up: number; down: number; total: number }>() as Map<string, { up: number; down: number; total: number }> & { market?: { up: number; down: number; total: number } };
    const market = { up: 0, down: 0, total: 0 };
    for (const s of series) {
      const id = s.stock.instrumentId;
      if (lastDay.get(id) !== day && last.has(id)) { prev.set(id, last.get(id)!); }
      const k = s.index.get(ts);
      if (k != null) { last.set(id, s.candles[k].close); lastDay.set(id, day); }
      if (lastDay.get(id) !== day || !prev.has(id)) continue;
      const diff = last.get(id)! - prev.get(id)!;
      const sec = bySector.get(s.stock.sector) ?? { up: 0, down: 0, total: 0 };
      market.total++; sec.total++;
      if (diff > 0) { market.up++; sec.up++; } else if (diff < 0) { market.down++; sec.down++; }
      bySector.set(s.stock.sector, sec);
    }
    bySector.market = market;
    out.set(ts, bySector);
  }
  return out;
}

export function runPortfolioBacktest(args: {
  universe: UniverseStock[]; data: Map<number, Candle[]>; configs: StrategyConfig[]; settings: RiskSettings;
  from: string; to: string; squareOff?: string;
}): PortfolioResult {
  const { settings, configs } = args;
  const squareOff = args.squareOff ?? '15:10';
  const window = Math.max(...configs.map(strategyLookbackCandles));
  const series: Series[] = args.universe.flatMap(stock => {
    const candles = [...(args.data.get(stock.instrumentId) ?? [])].sort((a, b) => a.timestamp - b.timestamp);
    if (!candles.length) return [];
    const vols = candles.map(c => c.volume);
    const volAvg = candles.map((_, k) => { if (k < 20) return null; let s = 0; for (let j = k - 20; j < k; j++) s += vols[j]; return s / 20; });
    return [{ stock, candles, index: new Map(candles.map((c, k) => [c.timestamp, k])), htf: to15m(candles), volAvg }];
  });
  const timeline = [...new Set(series.flatMap(s => s.candles.map(c => c.timestamp)))].sort((a, b) => a - b);
  const breadth = breadthTimeline(series, timeline);
  const byId = new Map(series.map(s => [s.stock.instrumentId, s]));
  const slip = (p: number, side: 'BUY' | 'SELL') => Math.round(p * (side === 'BUY' ? 1 + settings.slippagePct / 100 : 1 - settings.slippagePct / 100));
  const sideOf = (c: StrategyConfig): 'BUY' | 'SELL' => (c.direction === 'BULLISH' ? 'BUY' : 'SELL');
  const hhmm = (x: string) => Number(x.slice(0, 2)) * 60 + Number(x.slice(3, 5));
  const windowStart = Math.min(...configs.map(c => hhmm(c.timeWindow.start))); const windowEnd = Math.max(...configs.map(c => hhmm(c.timeWindow.end)));
  // Pre-check only when every config requires volume expansion; otherwise no candle may be skipped.
  const volRules = configs.map(c => c.entry.rules.find(r => r.type === 'VOLUME_EXPANSION') as { multiplier: number } | undefined);
  const minVolMultiple = volRules.every(Boolean) ? Math.min(...volRules.map(r => r!.multiplier)) : 0;

  let state = initialState('BACKTEST', settings, args.from);
  const trades: AutoTrade[] = []; const signals: AutoSignalLog[] = [];
  let pos: null | { s: Series; side: 'BUY' | 'SELL'; qty: number; entry: number; stop: number; target: number; entryTime: number; signalTime: number; risk: number; rules: SimTrade['rulesAtEntry']; score: number } = null;
  type Pending = { s: Series; side: 'BUY' | 'SELL'; e: StrategyEvaluation; signalTime: number; day: string; log: AutoSignalLog };
  let pending: Pending | null = null;
  let peak = settings.capital; let maxDdPct = 0;
  const sessions = new Set<string>();

  const close = (exitTime: number, exitRaw: number, reason: SimTrade['exitReason'], slipIt: boolean) => {
    const p = pos!;
    const exitSide = p.side === 'BUY' ? 'SELL' : 'BUY';
    const exit = slipIt ? slip(exitRaw, exitSide) : exitRaw;
    const sign = p.side === 'BUY' ? 1 : -1;
    const points = sign * (exit - p.entry);
    const grossPnl = points * p.qty / 100;
    const charges = roundTripCharges(settings.charges, p.side === 'BUY' ? 'BULLISH' : 'BEARISH', p.entry, exit, p.qty);
    const netPnl = grossPnl - charges;
    trades.push({ symbol: p.s.stock.symbol, side: p.side, instrumentId: p.s.stock.instrumentId, entryTime: p.entryTime, signalTime: p.signalTime, entryPrice: p.entry,
      exitTime, exitPrice: exit, quantity: p.qty, direction: p.side === 'BUY' ? 'BULLISH' : 'BEARISH', exitReason: reason, stopLoss: p.stop, target: p.target,
      points, grossPnl, charges, netPnl, rMultiple: p.risk > 0 ? netPnl / p.risk : null, score: p.score, rulesAtEntry: p.rules });
    state = applyClosedTrade(state, settings, netPnl);
    peak = Math.max(peak, state.equity); maxDdPct = Math.max(maxDdPct, (peak - state.equity) / peak * 100);
    pos = null;
  };

  for (const ts of timeline) {
    const day = istDayKey(ts);
    if (state.tradingDate !== day) state = rollDay(state, day);
    const closeTime = ts + M5;
    const inRange = day >= args.from && day <= args.to;
    if (inRange) sessions.add(day);
    const squareOffAt = istTimeOnDay(ts, squareOff);

    // A. Fill the pending entry at this candle's open (re-sized at the actual fill; structure stop stays absolute).
    if (pending) {
      const p: Pending = pending; const k = p.s.index.get(ts);
      if (k != null) {
        pending = null;
        const c = p.s.candles[k];
        if (day !== p.day || ts >= squareOffAt) { p.log.outcome = 'SKIPPED'; p.log.reason = 'No candle left in the session before square-off'; }
        else {
          const entry = slip(c.open, p.side);
          const stop = p.e.levels!.stopLoss;
          const r = (p.side === 'BUY' ? entry - stop : stop - entry);
          const cfg = configs.find(x => sideOf(x) === p.side)!;
          const target = cfg.target.type === 'R_MULTIPLE' ? Math.round(entry + (p.side === 'BUY' ? 1 : -1) * cfg.target.value * Math.max(r, 0)) : p.e.levels!.target;
          const size = sizePosition({ direction: p.side, entry, stop, target, lotSize: p.s.stock.lotSize, riskAmount: riskAmount(state, settings), availableFunds: state.equity }, settings);
          if (r <= 0) { p.log.outcome = 'SKIPPED'; p.log.reason = 'Opened beyond the stop (gap)'; }
          else if (size.skipped) { p.log.outcome = 'SKIPPED'; p.log.reason = size.reason; }
          else {
            pos = { s: p.s, side: p.side, qty: size.qty, entry, stop, target, entryTime: ts, signalTime: p.signalTime, risk: size.netRisk, score: p.e.score,
              rules: p.e.rules.map(x => ({ id: x.id, status: x.status })) };
            state = applyEntry(state);
            p.log.reason = `Filled ${size.qty} @ ${(entry / 100).toFixed(2)} — ${size.reason}`;
          }
        }
      }
    }

    // B. Manage the open position on its own candle.
    if (pos) {
      const k = pos.s.index.get(ts);
      if (k != null) {
        const c = pos.s.candles[k]; const long = pos.side === 'BUY';
        if (long ? c.open <= pos.stop : c.open >= pos.stop) close(ts, c.open, 'STOP', true);
        else if (long ? c.open >= pos.target : c.open <= pos.target) close(ts, c.open, 'TARGET', false);
        else if (long ? c.low <= pos.stop : c.high >= pos.stop) close(ts, pos.stop, 'STOP', true);          // both touched → stop (loss)
        else if (long ? c.high >= pos.target : c.low <= pos.target) close(ts, pos.target, 'TARGET', false);
        else if (closeTime >= squareOffAt) close(closeTime, c.close, 'SQUARE_OFF', true);
      }
    }

    // C. Evaluate every stock at this close (both directions).
    if (!inRange || pending) continue;
    const t = istMinutes(closeTime);
    if (t < windowStart || t >= windowEnd) continue; // entry window by candle close (same as the engine's check)
    const b = breadth.get(ts);
    const candidates: { s: Series; cfg: StrategyConfig; e: StrategyEvaluation; vr: number }[] = [];
    for (const s of series) {
      const k = s.index.get(ts);
      if (k == null) continue;
      const avg = s.volAvg[k];
      if (avg == null || avg <= 0 || s.candles[k].volume < minVolMultiple * avg) continue; // rule 4 pre-check: a signal is impossible otherwise
      const sec = b?.get(s.stock.sector);
      const snap: BreadthSnapshot | null = b?.market ? { up: b.market.up, down: b.market.down, total: b.market.total, sector: s.stock.sector,
        sectorUp: sec?.up ?? 0, sectorDown: sec?.down ?? 0, sectorTotal: sec?.total ?? 0 } : null;
      const htfEnd = closedCount(s.htf, closeTime);
      const htf = s.htf.slice(Math.max(0, htfEnd - 200), htfEnd);
      for (const cfg of configs) {
        const e = evaluateStrategy({ ...cfg, instrument: { ...cfg.instrument, underlyingId: s.stock.instrumentId } },
          { candles: s.candles.slice(Math.max(0, k - window + 1), k + 1), now: closeTime, mode: 'HISTORICAL', htf, breadth: snap, tradesToday: state.tradesToday });
        const rulesPass = e.rules.every(r => r.status === 'PASS');
        if (!rulesPass) continue;
        const log: AutoSignalLog = { time: closeTime, symbol: s.stock.symbol, side: sideOf(cfg), outcome: 'SKIPPED', reason: '', rules: e.rules.map(r => ({ rule: r.label, status: r.status, reason: r.reason })) };
        signals.push(log);
        if (e.signal === 'NEUTRAL') { log.reason = e.blockedBy.join('; ') || 'Blocked'; continue; }
        candidates.push({ s, cfg, e, vr: s.candles[k].volume / avg });
        (e as StrategyEvaluation & { _log?: AutoSignalLog })._log = log;
      }
    }
    if (!candidates.length) continue;
    candidates.sort((a, b2) => b2.vr - a.vr);
    for (const [n, cand] of candidates.entries()) {
      const log = (cand.e as StrategyEvaluation & { _log?: AutoSignalLog })._log!;
      const decision = canEnter(state, settings, { openPositions: pos ? 1 : 0, hasPositionInInstrument: pos?.s === cand.s, openPnl: 0, now: closeTime });
      log.risk = decision.checks;
      if (n > 0) { log.reason = 'Another qualifying signal at the same time had higher relative volume'; continue; }
      if (!decision.allowed) { log.reason = `Risk: ${decision.checks.filter(c => !c.ok).map(c => `${c.rule} (${c.detail})`).join('; ')}`; continue; }
      log.outcome = 'TRADED';
      pending = { s: cand.s, side: sideOf(cand.cfg), e: cand.e, signalTime: closeTime, day, log };
    }
  }
  if (pos) { const p: NonNullable<typeof pos> = pos; const lastC = p.s.candles.at(-1)!; close(lastC.timestamp + M5, lastC.close, 'END_OF_DATA', true); }

  const traded = signals.filter(s => s.outcome === 'TRADED' && !s.reason.startsWith('Filled'));
  for (const s of traded) { s.outcome = 'SKIPPED'; s.reason ||= 'Not filled'; }
  return { from: args.from, to: args.to, trades, signals, summary: summarize(trades).summary, equityStart: settings.capital, equityEnd: state.equity,
    maxDrawdownPct: maxDdPct, sessions: sessions.size, ledger: state };
}
