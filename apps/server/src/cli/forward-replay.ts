/*
 * Replays the forward-test pipeline over past sessions of REAL Sahi data (verification while the market is closed).
 *   npm run forward:replay -- --strategy <id> --from 2026-12-08 [--to 2026-12-14] [--sync]
 *   npm run forward:replay -- --file <json> --underlying 736320 --from 2026-12-14
 * Same code path as live: evaluate each closed candle → log signal → outcome from real 1m candles (+ shadow/leg option
 * premium) → compare with a same-day backtest. Output is labelled REPLAY and is NOT written to the live forward tables.
 */
import fs from 'node:fs';
import path from 'node:path';
import { istDayKey, istMinutes, isRegularSession, type Candle, type ForwardSignal, type OptionLegRef, type StrategyConfig } from '@flow/shared';
import { SahiAuthService } from '../infrastructure/SahiAuthService.js';
import { SahiRestMarketDataProvider } from '../infrastructure/SahiRestMarketDataProvider.js';
import { runBacktest, type OptionSource } from '../backtest/engine.js';
import { CHARGE_PRESETS } from '../backtest/charges.js';
import { istDayStart, lastCompletedDay, loadCandles, syncCandles } from '../backtest/history.js';
import { CANDLE_MS, candleCloseTime, evaluateStrategy, strategyLookbackCandles } from '../strategy/engine.js';
import { OptionResolver, optionTypeFor, optionUniverse, toRef, underlyingSymbol, usesOptionLeg } from '../strategy/options.js';
import { StrategyRepository } from '../strategy/repository.js';
import { validateStrategy } from '../strategy/schema.js';
import { lookbackMs, toCandles } from '../strategy/service.js';
import { computeOutcome } from '../forward/outcome.js';
import { compareWithBacktest, summarizeSignals } from '../forward/report.js';

const args = process.argv.slice(2);
const opt = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const fail = (m: string): never => { console.error(m); process.exit(1); };
const MIN = 60_000;
const hhmm = (ms: number) => { const m = istMinutes(ms); return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
const rs = (p: number | null | undefined) => (p == null ? '—' : (p / 100).toFixed(2));
const r2 = (v: number | null | undefined) => (v == null ? '  —  ' : (v >= 0 ? '+' : '') + v.toFixed(2));

let config: StrategyConfig; let strategyId: number | null = null;
if (opt('strategy')) { strategyId = Number(opt('strategy')); config = new StrategyRepository().get(strategyId)?.config ?? fail('Strategy not found'); }
else if (opt('file')) {
  const raw = JSON.parse(fs.readFileSync(path.resolve(process.env.INIT_CWD ?? process.cwd(), opt('file')!), 'utf8'));
  if (opt('underlying')) raw.instrument = { ...raw.instrument, underlyingId: Number(opt('underlying')) };
  const v = validateStrategy(raw); config = v.ok ? v.config : fail(v.errors.join('\n'));
} else fail('Usage: npm run forward:replay -- (--strategy <id> | --file <json> --underlying <id>) --from YYYY-MM-DD [--to YYYY-MM-DD] [--sync]');
if (config!.timeframe === '1d') fail('Forward tests are intraday only.');

const rest = new SahiRestMarketDataProvider(new SahiAuthService());
const from = opt('from') ?? fail('--from is required');
const to = opt('to') ?? from;
if (to > lastCompletedDay()) fail(`Replay only completed sessions (≤ ${lastCompletedDay()}).`);
const id = config!.instrument.underlyingId;
const tf = config!.timeframe;
const warmFrom = istDayStart(from) - lookbackMs(config!, strategyLookbackCandles(config!));
const endMs = istDayStart(to) + 86_399_999;
const pause = () => new Promise(r => setTimeout(r, 1100));

if (args.includes('--sync')) { console.log(`Syncing ${tf} for #${id}…`); await syncCandles(rest, id, tf, warmFrom, endMs); }
const tfCandles = loadCandles(id, tf, warmFrom, endMs);
const symbol = await underlyingSymbol(id, rest).catch(() => null);
const resolver = symbol ? new OptionResolver(optionUniverse(symbol)) : null;
const window = strategyLookbackCandles(config!);
const minuteCache = new Map<string, Candle[]>();
async function minutes(instrumentId: number, day: string): Promise<Candle[]> {
  const key = `${instrumentId}:${day}`;
  if (!minuteCache.has(key)) { minuteCache.set(key, toCandles((await rest.getCandles(instrumentId, '1m', istDayStart(day), istDayStart(day) + 86_399_999, false, false)).candles)); await pause(); }
  return minuteCache.get(key)!;
}
const legSource: OptionSource | undefined = usesOptionLeg(config!) && resolver ? {
  resolve: (time, spot) => { const c = resolver.resolve(time, spot, optionTypeFor(config!), config!.instrument.trade.strike ?? 'ATM', config!.instrument.trade.strikeOffset ?? 0); return c ? toRef(c) : null; },
  candlesOf: optId => loadCandles(optId, tf, warmFrom, endMs)
} : undefined;

console.log(`REPLAY (not live) · ${config!.name} · #${id} ${tf} · ${from} → ${to}`);
const days = [...new Set(tfCandles.map(c => istDayKey(c.timestamp)))].filter(d => d >= from && d <= to);
let totalLive = 0; let totalMatched = 0; let totalBt = 0;
for (const day of days) {
  const dayCandles = tfCandles.filter(c => istDayKey(c.timestamp) === day);
  const signalMinutes = await minutes(id, day);
  const signals: ForwardSignal[] = [];
  for (const c of dayCandles) {
    const now = candleCloseTime(c, tf);
    if (!isRegularSession(now - 1)) continue;
    const i = tfCandles.indexOf(c);
    let option: { ref: OptionLegRef; candles: Candle[] } | null = null;
    if (legSource) { const ref = legSource.resolve(now, c.close); if (ref) option = { ref, candles: legSource.candlesOf(ref.instrumentId).filter(x => x.timestamp <= c.timestamp).slice(-window) }; }
    const counted = signals.filter(s => !s.overlap).length;
    const e = evaluateStrategy(config!, { candles: tfCandles.slice(Math.max(0, i - window + 1), i + 1), now, mode: 'HISTORICAL', tradesToday: counted, option, strategyId });
    if (e.signal === 'NEUTRAL') continue;
    // Option to watch: the strategy's own leg, or a shadow nearest-expiry ATM CE/PE for index strategies.
    let watch = e.option; let shadow = false;
    if (!watch && resolver) { const s = resolver.resolve(now, c.close, config!.direction === 'BULLISH' ? 'CE' : 'PE'); if (s) { watch = toRef(s); shadow = true; } }
    const optionMinutes = watch ? await minutes(watch.instrumentId, day) : undefined;
    const optionAtSignal = optionMinutes?.find(x => x.timestamp + MIN === now)?.close ?? null;
    const outcome = computeOutcome({
      config: config!, signalTime: now, reference: c.close, levelReference: e.levels?.reference ?? null, levelsOn: e.levelsOn,
      stopLoss: e.levels?.stopLoss ?? null, target: e.levels?.target ?? null,
      minutes: signalMinutes.filter(x => x.timestamp >= now - MIN), optionMinutes: optionMinutes?.filter(x => x.timestamp >= now - MIN), optionAtSignal,
      now: istDayStart(day) + 86_399_999
    });
    const overlap = signals.some(s => !s.overlap && (s.outcome?.exitTime ?? Infinity) > now);
    signals.push({
      id: signals.length + 1, strategyId: strategyId ?? 0, instrumentId: id, tradeDate: day, candleTime: c.timestamp, signalTime: now, evaluatedAt: now, latencyMs: 0,
      direction: config!.direction, score: e.score, overlap, status: 'CLOSED', outcome,
      snapshot: { strategyName: config!.name, timeframe: tf, direction: config!.direction, reference: c.close, levelReference: e.levels?.reference ?? null, levelsOn: e.levelsOn,
        stopLoss: e.levels?.stopLoss ?? null, target: e.levels?.target ?? null, ltp: null, tickTime: null, option: watch ? { ...watch, ltp: optionAtSignal, shadow } : null,
        rules: e.rules.map(r => ({ id: r.id, status: r.status, reason: r.reason })), invalidation: e.invalidation }
    });
  }
  const bt = runBacktest(config!, tfCandles, { from: day, to: day, slippagePct: 0, charges: CHARGE_PRESETS.NONE, sizing: { mode: 'FIXED', quantity: 1 } }, { option: legSource, strategyId });
  const cmp = compareWithBacktest(signals, bt.trades);
  const sum = summarizeSignals(signals);
  totalLive += sum.signals.counted; totalMatched += cmp.matched; totalBt += cmp.signals;
  console.log(`\n${day}: ${sum.signals.total} signal(s) (${sum.signals.overlapping} overlapping) · target ${sum.outcomes.target} / stop ${sum.outcomes.stop} / square-off ${sum.outcomes.squareOff} · ΣR ${r2(sum.outcomes.sumR)}`
    + ` · backtest ${cmp.signals} trades ΣR ${r2(cmp.sumR)} · matched ${cmp.matched}${cmp.missed.length ? ` · missed ${cmp.missed.join(',')}` : ''}${cmp.extra.length ? ` · extra ${cmp.extra.join(',')}` : ''}`);
  for (const s of signals) {
    const o = s.outcome!; const opt = s.snapshot.option;
    console.log(`  ${hhmm(s.signalTime)} ${s.overlap ? '(overlap) ' : ''}ref ${rs(s.snapshot.reference)} stop ${rs(s.snapshot.stopLoss)} tgt ${rs(s.snapshot.target)} → ${o.exit.padEnd(10)} R ${r2(o.resultR)}`
      + `  +5/15/30m R ${o.after.map(a => r2(a.moveR)).join(' ')}`
      + (opt ? `  ${opt.shadow ? 'shadow ' : ''}${opt.symbol} ₹${rs(opt.ltp)} Δ ${o.after.map(a => (a.premiumChange == null ? '—' : (a.premiumChange / 100).toFixed(2))).join('/')}` : ''));
  }
}
console.log(`\nTOTAL ${days.length} session(s): ${totalLive} counted replay signal(s), backtest ${totalBt} trade(s), matched ${totalMatched}.`);
void CANDLE_MS;
