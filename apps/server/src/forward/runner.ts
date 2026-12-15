import {
  istDayKey, istTimeOnDay, isRegularSession, isTickStale,
  type Candle, type ForwardSignal, type ForwardSignalSnapshot, type ForwardStatus, type StrategyConfig, type StrategyEvaluation
} from '@flow/shared';
import type { Gateway } from '../api/Gateway.js';
import type { SahiMarketDataProvider } from '../infrastructure/SahiMarketDataProvider.js';
import type { SahiRestMarketDataProvider } from '../infrastructure/SahiRestMarketDataProvider.js';
import { CANDLE_MS } from '../strategy/engine.js';
import { OptionResolver, optionUniverse, toRef, underlyingSymbol } from '../strategy/options.js';
import { StrategyRepository } from '../strategy/repository.js';
import type { StrategyService } from '../strategy/service.js';
import { toCandles } from '../strategy/service.js';
import { computeOutcome } from './outcome.js';
import { ForwardRepository } from './repository.js';

const TICK_MS = 5_000;
/** Evaluate this long after a candle closes, so Sahi has finalised it. */
const EVAL_DELAY_MS = 4_000;
/** If the closed candle is still not returned this long after its close, evaluate anyway (freshness will say why). */
const CANDLE_WAIT_MS = 60_000;
const OUTCOME_EVERY_MS = 60_000;

interface RunState { lastCandleTime: number | null; lastEvaluatedAt: number | null; lastFreshness: string | null; busy: boolean }

/**
 * Stage 3 runner — live forward test, SIGNAL-ONLY (no orders, no money).
 * During market hours it evaluates each enabled strategy once per closed candle on live Sahi data, logs every signal
 * with what was known at that moment (incl. the option that would be bought), and keeps updating each signal's
 * outcome from real candles with the backtest's conventions. Data-quality events go to forward_events.
 */
export class ForwardRunner {
  private repo = new ForwardRepository();
  private strategies = new StrategyRepository();
  private state = new Map<number, RunState>();
  private timer?: NodeJS.Timeout;
  private lastOutcomeRun = 0;
  private finalisedDay = '';

  constructor(private deps: {
    service: StrategyService; rest: SahiRestMarketDataProvider; stream: SahiMarketDataProvider; gateway: Gateway;
    log: (msg: string, extra?: Record<string, unknown>) => void;
  }) {}

  async start(): Promise<void> {
    const ids = this.enabledConfigs().map(s => s.config.instrument.underlyingId);
    if (ids.length) await this.deps.stream.pin(ids);
    this.timer = setInterval(() => { void this.tick(); }, TICK_MS);
    this.timer.unref();
  }

  stop(): void { if (this.timer) clearInterval(this.timer); }

  async setEnabled(strategyId: number, enabled: boolean): Promise<void> {
    const s = this.strategies.get(strategyId);
    if (!s) throw new Error('Strategy not found');
    if (enabled && s.config.timeframe === '1d') throw new Error('Forward tests run on intraday timeframes only');
    this.repo.setEnabled(strategyId, enabled);
    this.repo.event(enabled ? 'STARTED' : 'STOPPED', { strategyName: s.name, instrumentId: s.config.instrument.underlyingId }, strategyId);
    if (enabled) await this.deps.stream.pin([s.config.instrument.underlyingId]);
    else {
      const stillUsed = this.enabledConfigs().some(x => x.config.instrument.underlyingId === s.config.instrument.underlyingId);
      if (!stillUsed) await this.deps.stream.unpin([s.config.instrument.underlyingId]);
    }
  }

  status(): ForwardStatus[] {
    const today = istDayKey(Date.now());
    return this.repo.tests().flatMap(t => {
      const s = this.strategies.get(t.strategyId);
      if (!s) return [];
      const st = this.state.get(t.strategyId);
      return [{
        strategyId: s.id, strategyName: s.name, instrumentId: s.config.instrument.underlyingId, timeframe: s.config.timeframe,
        enabled: t.enabled, running: t.enabled && isRegularSession(Date.now()),
        lastEvaluatedAt: st?.lastEvaluatedAt ?? null, lastCandleTime: st?.lastCandleTime ?? null, lastFreshness: st?.lastFreshness ?? null,
        signalsToday: this.repo.signals(today, s.id).length
      }];
    });
  }

  private enabledConfigs() {
    return this.repo.tests().filter(t => t.enabled).flatMap(t => { const s = this.strategies.get(t.strategyId); return s ? [s] : []; });
  }

  /** Close time of the latest candle that should be final by now (aligned to 09:15 IST), or null before the first one. */
  static latestClosedBoundary(now: number, config: Pick<StrategyConfig, 'timeframe'>): number | null {
    const tf = CANDLE_MS[config.timeframe];
    const start = istTimeOnDay(now, '09:15');
    const end = istTimeOnDay(now, '15:30');
    const n = Math.floor((Math.min(now - EVAL_DELAY_MS, end) - start) / tf);
    return n >= 1 ? start + n * tf : null;
  }

  async tick(now = Date.now()): Promise<void> {
    try {
      if (isRegularSession(now)) {
        for (const s of this.enabledConfigs()) await this.evaluate(s.id, s.config, now);
        if (now - this.lastOutcomeRun >= OUTCOME_EVERY_MS) { this.lastOutcomeRun = now; await this.updateOutcomes(now); }
      } else if (now >= istTimeOnDay(now, '15:31') && this.finalisedDay !== istDayKey(now)) {
        this.finalisedDay = istDayKey(now);
        await this.updateOutcomes(now);
      }
    } catch (error) {
      this.repo.event('ERROR', { message: String(error) });
      this.deps.log('Forward runner error', { error: String(error) });
    }
  }

  private async evaluate(strategyId: number, config: StrategyConfig, now: number): Promise<void> {
    const st = this.state.get(strategyId) ?? { lastCandleTime: null, lastEvaluatedAt: null, lastFreshness: null, busy: false };
    this.state.set(strategyId, st);
    if (st.busy) return;
    const boundary = ForwardRunner.latestClosedBoundary(now, config);
    if (boundary == null) return;
    const tf = CANDLE_MS[config.timeframe];
    const candleTime = boundary - tf;
    if (st.lastCandleTime != null && candleTime <= st.lastCandleTime) return;

    st.busy = true;
    try {
      const today = istDayKey(now);
      const todays = this.repo.signals(today, strategyId);
      const e = await this.deps.service.evaluateLive(config, strategyId, todays.filter(x => !x.overlap).length);
      // Sahi may need a few seconds to finalise the candle: retry until it appears (bounded).
      if ((e.candleTime ?? 0) < candleTime && now - boundary < CANDLE_WAIT_MS) return;
      if (st.lastCandleTime != null && istDayKey(st.lastCandleTime) === today && candleTime - st.lastCandleTime > tf) {
        this.repo.event('MISSED_EVALUATION', { fromCandle: st.lastCandleTime + tf, toCandle: candleTime - tf, candles: Math.round((candleTime - st.lastCandleTime) / tf) - 1 }, strategyId, now);
      }
      st.lastCandleTime = candleTime; st.lastEvaluatedAt = now; st.lastFreshness = e.freshness.status;
      new StrategyRepository().recordEvaluation(e);

      const tick = this.deps.gateway.latestTick(config.instrument.underlyingId) ?? null;
      const tickAgeMs = tick ? now - (tick.lastTradeTime ?? tick.receivedAt) : null;
      const latencyMs = now - boundary;
      this.repo.event('EVALUATED', { candleTime, evaluatedCandle: e.candleTime, latencyMs, tickAgeMs, freshness: e.freshness.status, signal: e.signal, score: e.score }, strategyId, now);
      if (e.freshness.status !== 'FRESH') this.repo.event('STALE', { candleTime, status: e.freshness.status, reasons: e.freshness.reasons }, strategyId, now);
      if (e.signal === 'NEUTRAL') return;

      const snapshot = await this.snapshot(config, e, tick?.lastTradePricePaise ?? null, tick ? tick.lastTradeTime ?? tick.receivedAt : null, now);
      const overlap = todays.some(x => !x.overlap && (x.outcome == null || x.outcome.exit === 'OPEN' || (x.outcome.exitTime ?? Infinity) > boundary));
      const id = this.repo.insertSignal({
        strategyId, instrumentId: config.instrument.underlyingId, tradeDate: today, candleTime, signalTime: boundary, evaluatedAt: now, latencyMs,
        direction: config.direction, score: e.score, overlap, snapshot
      });
      if (id == null) this.repo.event('DUPLICATE_SIGNAL', { candleTime }, strategyId, now);
      else this.deps.log('Forward signal', { strategyId, direction: config.direction, candleTime, overlap });
    } finally {
      st.busy = false;
    }
  }

  /** What is known at the signal: levels, live LTP, and the option that would be bought (or a shadow ATM option for index strategies). */
  private async snapshot(config: StrategyConfig, e: StrategyEvaluation, ltp: number | null, tickTime: number | null, now: number): Promise<ForwardSignalSnapshot> {
    let option: ForwardSignalSnapshot['option'] = null;
    let ref = e.option;
    let shadow = false;
    if (!ref) {
      const symbol = await underlyingSymbol(config.instrument.underlyingId, this.deps.rest).catch(() => null);
      const spot = ltp ?? e.levels?.reference;
      const contract = symbol && spot ? new OptionResolver(optionUniverse(symbol)).resolve(now, spot, config.direction === 'BULLISH' ? 'CE' : 'PE') : null;
      if (contract) { ref = toRef(contract); shadow = true; }
    }
    if (ref) {
      const quotes = await this.deps.rest.getQuotes([ref.instrumentId]).catch(() => ({}) as Record<string, { lastTradePrice: number }>);
      option = { ...ref, ltp: quotes[String(ref.instrumentId)]?.lastTradePrice ?? null, shadow };
    }
    return {
      strategyName: config.name, timeframe: config.timeframe, direction: config.direction,
      reference: e.signalClose ?? 0, levelReference: e.levels?.reference ?? null,
      levelsOn: e.levelsOn, stopLoss: e.levels?.stopLoss ?? null, target: e.levels?.target ?? null,
      ltp, tickTime, option,
      rules: e.rules.map(r => ({ id: r.id, status: r.status, reason: r.reason })), invalidation: e.invalidation
    };
  }

  /** Refresh outcomes of open signals from real 1m candles (one request per instrument/option per run). */
  async updateOutcomes(now = Date.now()): Promise<void> {
    const open = this.repo.openSignals();
    if (!open.length) return;
    const cache = new Map<number, Candle[]>();
    const minutesOf = async (id: number, from: number) => {
      if (!cache.has(id)) cache.set(id, toCandles((await this.deps.rest.getCandles(id, '1m', from - 60_000, Math.min(now, istTimeOnDay(from, '15:30')), false, false)).candles));
      return cache.get(id)!;
    };
    for (const s of open) {
      const strategy = this.strategies.get(s.strategyId);
      if (!strategy) continue;
      try {
        const dayStart = Math.min(...open.filter(x => x.tradeDate === s.tradeDate).map(x => x.signalTime));
        const minutes = (await minutesOf(s.instrumentId, dayStart)).filter(c => c.timestamp >= s.signalTime - 60_000);
        const opt = s.snapshot.option;
        const optionMinutes = opt ? (await minutesOf(opt.instrumentId, dayStart)).filter(c => c.timestamp >= s.signalTime - 60_000) : undefined;
        this.repo.updateOutcome(s.id, computeOutcome({
          config: strategy.config, signalTime: s.signalTime, reference: s.snapshot.reference, levelReference: s.snapshot.levelReference, levelsOn: s.snapshot.levelsOn,
          stopLoss: s.snapshot.stopLoss, target: s.snapshot.target, minutes, optionMinutes, optionAtSignal: opt?.ltp ?? null, now
        }));
      } catch (error) {
        this.repo.event('ERROR', { signalId: s.id, message: `Outcome update failed: ${String(error)}` }, s.strategyId, now);
      }
    }
  }
}

export type { ForwardSignal };
