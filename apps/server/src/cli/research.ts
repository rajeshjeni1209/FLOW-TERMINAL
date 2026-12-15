/*
 * Strategy research with a held-out test. Re-runnable on fresher data.
 *   npm run research -- --family PRICE|VOLUME --underlying 736320 --cross 10854 --design 2024-09-02:2025-12-31 --test 2026-01-01 [--sync] [--out report.json]
 *
 * Method (decided BEFORE looking at results):
 *  1. A fixed grid of hypotheses built only from Stage-1 rules (trend, breakout, EMA cross; both directions).
 *  2. Every config is backtested on the DESIGN period of the main instrument only.
 *  3. Ranking uses design-period results only: ≥ 40 trades, profit factor ≥ 1.1, then avg R × √trades.
 *  4. The top-ranked config is then run ONCE on the untouched TEST period and on a CROSS instrument it was never tuned on.
 * Sizing: 1 lot of the instrument's nearest index future from the scrip master (historic lot sizes differed).
 * P&L is on the index level as a futures proxy; charges FUTURES preset; slippage 0.01% per fill.
 */
import fs from 'node:fs';
import path from 'node:path';
import { istDayKey, type Candle, type CandleSize, type RuleConfig, type StrategyBacktestResult, type StrategyConfig } from '@flow/shared';
import { sqliteDb } from '../db/database.js';
import { SahiAuthService } from '../infrastructure/SahiAuthService.js';
import { SahiRestMarketDataProvider } from '../infrastructure/SahiRestMarketDataProvider.js';
import { runBacktest } from '../backtest/engine.js';
import { CHARGE_PRESETS } from '../backtest/charges.js';
import { istDayStart, lastCompletedDay, loadCandles, syncCandles } from '../backtest/history.js';
import { validateStrategy } from '../strategy/schema.js';

const args = process.argv.slice(2);
const opt = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const range = (s: string | undefined, fallback: [string, string]): [string, string] => { if (!s) return fallback; const [a, b] = s.split(':'); return [a, b || lastCompletedDay()]; };
const main = Number(opt('underlying') ?? 736320);
const cross = opt('cross') ? Number(opt('cross')) : null;
const design = range(opt('design'), ['2024-09-02', '2025-12-31']);
const test = range(opt('test'), ['2026-01-01', lastCompletedDay()]);
const HISTORY_START = '2024-08-01';
const TIMEFRAMES: CandleSize[] = ['5m', '15m'];
/** PRICE = EMA/breakout only (usable on all index history); VOLUME = VWAP/volume rules (index volume exists only from Jul 2025). */
const FAMILY = (opt("family") ?? "PRICE").toUpperCase() as "PRICE" | "VOLUME";

/**
 * Lot size of the nearest unexpired index future. Index rows in the Sahi scrip master carry no underlying_symbol,
 * so the link is derived from real data: the index's option chain → an option leg's instrument → its underlying_symbol.
 * Override with --lot-<instrumentId> <n>.
 */
async function futuresLot(instrumentId: number): Promise<number> {
  const override = opt(`lot-${instrumentId}`);
  if (override) return Number(override);
  let symbol = (sqliteDb.prepare(`SELECT underlying_symbol FROM instruments WHERE id=?`).get(instrumentId) as { underlying_symbol: string | null } | undefined)?.underlying_symbol ?? null;
  if (!symbol) {
    const [expiry] = await rest.getExpiries(instrumentId);
    const chain = expiry ? await rest.getOptionChain(instrumentId, expiry) : null;
    const legId = chain?.strikes.flatMap(s => [s.ce?.instrumentId, s.pe?.instrumentId]).find((x): x is number => x != null);
    symbol = legId ? (sqliteDb.prepare(`SELECT underlying_symbol FROM instruments WHERE id=?`).get(legId) as { underlying_symbol: string | null } | undefined)?.underlying_symbol ?? null : null;
  }
  const rows = sqliteDb.prepare(`SELECT expiry_date, lot_size FROM instruments WHERE instrument_type='FUTIDX' AND underlying_symbol=?`).all(symbol ?? '') as { expiry_date: string; lot_size: number }[];
  const toIso = (d: string) => d.split('-').reverse().join('-'); // DD-MM-YYYY → YYYY-MM-DD
  const live = rows.filter(r => toIso(r.expiry_date) >= istDayKey(Date.now())).sort((a, b) => toIso(a.expiry_date).localeCompare(toIso(b.expiry_date)));
  if (!live.length) throw new Error(`No index future found in the scrip master for instrument #${instrumentId}`);
  return live[0].lot_size;
}

// ── Hypothesis grid ──
type Setup = 'TREND' | 'BREAKOUT' | 'CROSS';
interface Variant { setup: Setup; tf: CandleSize; dir: 'BULLISH' | 'BEARISH'; slPct: number; r: number; window: 'FULL' | 'MORNING'; vwapExit: boolean; lookback?: number }

const rule = (r: Record<string, unknown>) => ({ weight: 1, required: false, ...r }) as RuleConfig;
function build(v: Variant, underlyingId: number): StrategyConfig {
  const up = v.dir === 'BULLISH';
  const vwap = rule({ type: 'PRICE_VS_VWAP', condition: up ? 'ABOVE' : 'BELOW', bufferPercent: 0, lookback: 20 });
  const ema = (relation: string) => rule({ type: "EMA_RELATION", relation, fast: 9, slow: 20, long: 50 });
  // PRICE family: no volume/VWAP (Sahi index volume is 0 before Jul 2025). VOLUME family: original VWAP/volume ideas.
  const priceEntry: Record<Setup, RuleConfig[]> = {
    TREND: [ema(up ? "STACK_UP" : "STACK_DOWN")],
    BREAKOUT: [rule({ type: "BREAKOUT", direction: up ? "UP" : "DOWN", lookback: v.lookback ?? 12 }), ema(up ? "FAST_ABOVE_SLOW" : "FAST_BELOW_SLOW")],
    CROSS: [ema(up ? "CROSS_ABOVE" : "CROSS_BELOW")]
  };
  const entry: Record<Setup, RuleConfig[]> = {
    TREND: [vwap, rule({ type: 'EMA_RELATION', relation: up ? 'STACK_UP' : 'STACK_DOWN', fast: 9, slow: 20, long: 50 })],
    BREAKOUT: [rule({ type: 'BREAKOUT', direction: up ? 'UP' : 'DOWN', lookback: v.lookback ?? 12 }), vwap, rule({ type: 'VOLUME_EXPANSION', lookback: 20, multiplier: 1.5 })],
    CROSS: [rule({ type: 'EMA_RELATION', relation: up ? 'CROSS_ABOVE' : 'CROSS_BELOW', fast: 9, slow: 20, long: 50 }), vwap]
  };
  const name = `${FAMILY === "PRICE" ? "P:" : "V:"}${v.setup}${v.lookback ? v.lookback : ''} ${v.dir === 'BULLISH' ? 'LONG' : 'SHORT'} ${v.tf} SL${v.slPct}% ${v.r}R ${v.window}${v.vwapExit ? (FAMILY === "PRICE" ? " +EMAexit" : " +VWAPexit") : ""}`;
  const raw = {
    schemaVersion: 1, name, instrument: { underlyingId, trade: { segment: 'FUTURES' } }, timeframe: v.tf, direction: v.dir,
    entry: { logic: "ALL", rules: (FAMILY === "PRICE" ? priceEntry : entry)[v.setup] },
    exit: { rules: !v.vwapExit ? [] : FAMILY === "PRICE" ? [ema(up ? "CROSS_BELOW" : "CROSS_ABOVE")] : [rule({ type: "PRICE_VS_VWAP", condition: up ? "BELOW" : "ABOVE", bufferPercent: 0, lookback: 20 })] },
    stopLoss: { type: 'PERCENT', value: v.slPct }, target: { type: 'R_MULTIPLE', value: v.r }, maxTradesPerDay: 2,
    timeWindow: v.window === 'FULL' ? { start: '09:30', end: '14:30', squareOff: '15:15' } : { start: '09:30', end: '11:30', squareOff: '15:15' },
    risk: { mode: 'AMOUNT', value: 5000 }
  };
  const valid = validateStrategy(raw);
  if (!valid.ok) throw new Error(`Grid config invalid (${name}): ${valid.errors.join('; ')}`);
  return valid.config;
}

const variants: Variant[] = [];
for (const setup of ['TREND', 'BREAKOUT', 'CROSS'] as Setup[])
  for (const tf of TIMEFRAMES) for (const dir of ['BULLISH', 'BEARISH'] as const) for (const slPct of [0.2, 0.4]) for (const r of [1.5, 3])
    for (const window of ['FULL', 'MORNING'] as const) for (const vwapExit of [false, true])
      for (const lookback of setup === 'BREAKOUT' ? [12, 24] : [undefined]) variants.push({ setup, tf, dir, slPct, r, window, vwapExit, lookback });

// ── Data ──
const rest = new SahiRestMarketDataProvider(new SahiAuthService());
const instruments = [main, ...(cross ? [cross] : [])];
if (args.includes('--sync')) {
  for (const id of instruments) for (const tf of TIMEFRAMES) {
    process.stdout.write(`Sync #${id} ${tf}… `);
    console.log(`${await syncCandles(rest, id, tf, istDayStart(HISTORY_START), istDayStart(test[1]) + 86_399_999)} candles`);
    await new Promise(r => setTimeout(r, 1500));
  }
}
const candles = new Map<string, Candle[]>();
for (const id of instruments) for (const tf of TIMEFRAMES) candles.set(`${id}:${tf}`, loadCandles(id, tf, istDayStart(HISTORY_START), istDayStart(test[1]) + 86_399_999));
const lots = new Map<number, number>();
for (const id of instruments) lots.set(id, await futuresLot(id));

const run = (cfg: StrategyConfig, id: number, [from, to]: [string, string]) => runBacktest({ ...cfg, instrument: { ...cfg.instrument, underlyingId: id } },
  candles.get(`${id}:${cfg.timeframe}`)!, { from, to, slippagePct: 0.01, charges: CHARGE_PRESETS.FUTURES, sizing: { mode: 'FIXED', quantity: lots.get(id)! } });

// ── 1–3: design-period grid on the main instrument ──
console.log(`\n[${FAMILY}] ${variants.length} configs · design ${design.join('→')} on #${main} (lot ${lots.get(main)}) …`);
const t0 = Date.now();
const designResults = variants.map((v, i) => {
  const cfg = build(v, main);
  const r = run(cfg, main, design);
  if ((i + 1) % 32 === 0) console.log(`  ${i + 1}/${variants.length} (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
  return { variant: v, config: cfg, s: r.summary };
});
const scoreOf = (s: StrategyBacktestResult['summary']) => (s.avgR ?? -99) * Math.sqrt(s.trades);
const eligible = designResults.filter(d => d.s.trades >= 40 && (d.s.profitFactor ?? 0) >= 1.1).sort((a, b) => scoreOf(b.s) - scoreOf(a.s));
const ranked = [...designResults].sort((a, b) => scoreOf(b.s) - scoreOf(a.s));

const fmt = (s: StrategyBacktestResult['summary']) => `${String(s.trades).padStart(4)}t  win ${s.winRate == null ? '  — ' : (s.winRate * 100).toFixed(0).padStart(3) + '%'}  PF ${(s.profitFactor ?? 0).toFixed(2)}  avgR ${(s.avgR ?? 0).toFixed(2).padStart(5)}  net ₹${Math.round(s.netPnl).toLocaleString('en-IN').padStart(10)}  DD ₹${Math.round(s.maxDrawdown).toLocaleString('en-IN')}`;
console.log(`\nDesign-period top 10 by avgR×√trades (of ${variants.length}; ${eligible.length} pass ≥40 trades & PF ≥ 1.1):`);
for (const d of ranked.slice(0, 10)) console.log(`  ${fmt(d.s)}  ${d.config.name}`);
const profitable = designResults.filter(d => d.s.netPnl > 0).length;
console.log(`Configs with positive net P&L in design: ${profitable}/${variants.length}`);

// ── 4: one held-out check of the selected config ──
const report: Record<string, unknown> = { family: FAMILY, method: 'fixed grid → rank on design only → single held-out test + cross-instrument', design, test, main, cross, lots: Object.fromEntries(lots), configsTried: variants.length, configsProfitableInDesign: profitable, eligible: eligible.length,
  top10Design: ranked.slice(0, 10).map(d => ({ name: d.config.name, summary: d.s })) };
if (!eligible.length) {
  console.log('\nNo config met the design-period bar (≥40 trades, PF ≥ 1.1). Nothing is recommended — the held-out test is not run, to avoid picking a loser by its test result.');
  report.selected = null;
} else {
  const best = eligible[0];
  const testRun = run(best.config, main, test);
  const crossDesign = cross ? run(best.config, cross, design) : null;
  const crossTest = cross ? run(best.config, cross, test) : null;
  console.log(`\nSELECTED (design only): ${best.config.name}`);
  console.log(`  design #${main}     ${fmt(best.s)}`);
  console.log(`  TEST   #${main}     ${fmt(testRun.summary)}   ← untouched period`);
  if (crossDesign && crossTest) {
    console.log(`  cross  #${cross} des ${fmt(crossDesign.summary)}`);
    console.log(`  cross  #${cross} test ${fmt(crossTest.summary)}`);
  }
  console.log(`  test by time of day: ${testRun.byTimeOfDay.map(b => `${b.key} ${b.trades}t ₹${Math.round(b.netPnl).toLocaleString('en-IN')}`).join(' | ')}`);
  report.selected = { config: best.config, design: best.s, test: testRun.summary, testByTimeOfDay: testRun.byTimeOfDay, testByMonth: testRun.byMonth,
    crossDesign: crossDesign?.summary ?? null, crossTest: crossTest?.summary ?? null };
}
const out = opt('out');
if (out) { fs.writeFileSync(path.resolve(process.env.INIT_CWD ?? process.cwd(), out), JSON.stringify(report, null, 2)); console.log(`\nReport written to ${out}`); }
