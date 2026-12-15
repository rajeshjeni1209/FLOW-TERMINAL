/*
 * Reward:risk study for the user's higher-low hammer / lower-high shooting-star setup (index level, futures proxy).
 *   npm run rr-study -- --underlying 736320 --cross 10854 --design 2024-09-02:2025-12-31 --test 2026-01-01 [--tf 2m]
 * Grid: target 1:1 … 1:12 × stop (fixed 0.2% vs STRUCTURE = beyond the hammer low/star high) × management
 * (none / breakeven at +1R / breakeven + trail 1R after +2R) × direction. Ranked on the DESIGN period only; the
 * best config is then run once on the untouched TEST period and on the CROSS instrument. Uses cached candles only.
 */
import { istDayKey, type CandleSize, type RuleConfig, type StrategyConfig, type BacktestSummary } from '@flow/shared';
import { runBacktest } from '../backtest/engine.js';
import { CHARGE_PRESETS } from '../backtest/charges.js';
import { istDayStart, lastCompletedDay, loadCandles } from '../backtest/history.js';
import { validateStrategy } from '../strategy/schema.js';
import { sqliteDb } from '../db/database.js';

const args = process.argv.slice(2);
const opt = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const range = (s: string | undefined, d: [string, string]): [string, string] => { if (!s) return d; const [a, b] = s.split(':'); return [a, b || lastCompletedDay()]; };
const main = Number(opt('underlying') ?? 736320);
const cross = opt('cross') ? Number(opt('cross')) : null;
const design = range(opt('design'), ['2024-09-02', '2025-12-31']);
const test = range(opt('test'), ['2026-01-01', lastCompletedDay()]);
const tf = (opt('tf') ?? '2m') as CandleSize;

/** Nearest index-future lot from the scrip master; index rows have no underlying symbol, so it is passed in or derived by name. */
const lot = (id: number) => Number(opt(`lot-${id}`) ?? (id === main ? opt('lot') : opt('cross-lot')) ?? NaN);
for (const id of [main, ...(cross ? [cross] : [])]) if (!Number.isFinite(lot(id))) { console.error(`Pass --lot-${id} <lot size> (from the scrip master).`); process.exit(1); }

const TARGETS = [1, 2, 3, 4, 6, 12];
const STOPS = [{ key: 'fix0.2%', stop: { type: 'PERCENT', value: 0.2 } }, { key: 'structure', stop: { type: 'STRUCTURE', value: 0.01 } }] as const;
const MGMT = [{ key: 'none', m: undefined }, { key: 'BE@1R', m: { breakevenAtR: 1 } }, { key: 'BE@1R+trail', m: { breakevenAtR: 1, trailAfterR: 2, trailR: 1 } }] as const;

function build(dir: 'BULLISH' | 'BEARISH', r: number, stop: (typeof STOPS)[number], m: (typeof MGMT)[number]): StrategyConfig {
  const raw = {
    schemaVersion: 1, name: `${dir === 'BULLISH' ? 'LONG hammer' : 'SHORT star'} 1:${r} ${stop.key} ${m.key}`,
    instrument: { underlyingId: main, trade: { segment: 'FUTURES' } }, timeframe: tf, direction: dir,
    entry: { logic: 'ALL', rules: [{ type: 'SWING_REJECTION', pattern: dir === 'BULLISH' ? 'HAMMER' : 'SHOOTING_STAR' } as unknown as RuleConfig] },
    stopLoss: stop.stop, target: { type: 'R_MULTIPLE', value: r }, maxTradesPerDay: 3,
    timeWindow: { start: '09:30', end: '14:45', squareOff: '15:15' }, risk: { mode: 'AMOUNT', value: 5000 },
    ...(m.m ? { management: m.m } : {})
  };
  const v = validateStrategy(raw);
  if (!v.ok) throw new Error(v.errors.join('; '));
  return v.config;
}

const cache = new Map<number, ReturnType<typeof loadCandles>>();
const candlesOf = (id: number) => { if (!cache.has(id)) cache.set(id, loadCandles(id, tf, istDayStart('2024-08-01'), istDayStart(test[1]) + 86_399_999)); return cache.get(id)!; };
const run = (cfg: StrategyConfig, id: number, [from, to]: [string, string]) =>
  runBacktest({ ...cfg, instrument: { ...cfg.instrument, underlyingId: id } }, candlesOf(id), { from, to, slippagePct: 0.01, charges: CHARGE_PRESETS.FUTURES, sizing: { mode: 'FIXED', quantity: lot(id) } }).summary;

if (!candlesOf(main).length) { console.error(`No cached ${tf} candles for #${main}. Run a backtest with sync first.`); process.exit(1); }
const pct = (v: number | null) => (v == null ? '  — ' : `${(v * 100).toFixed(0).padStart(3)}%`);
const rupee = (v: number) => `₹${Math.round(v).toLocaleString('en-IN')}`;
const row = (s: BacktestSummary) => `${String(s.trades).padStart(5)}t win ${pct(s.winRate)} PF ${(s.profitFactor ?? 0).toFixed(2)} avgR ${(s.avgR ?? 0).toFixed(2).padStart(5)} net ${rupee(s.netPnl).padStart(11)} DD ${rupee(s.maxDrawdown)}`;

console.log(`R:R study · ${tf} · design ${design.join('→')} on #${main} (lot ${lot(main)}) · FUTURES charges, 0.01% slippage · ${istDayKey(Date.now())}`);
const results: { cfg: StrategyConfig; s: BacktestSummary }[] = [];
for (const dir of ['BULLISH', 'BEARISH'] as const) {
  console.log(`\n${dir === 'BULLISH' ? 'LONG — higher-low hammer' : 'SHORT — lower-high shooting star'}`);
  for (const stop of STOPS) for (const m of MGMT) {
    for (const r of TARGETS) {
      const cfg = build(dir, r, stop, m);
      const s = run(cfg, main, design);
      results.push({ cfg, s });
      console.log(`  1:${String(r).padEnd(2)} ${stop.key.padEnd(9)} ${m.key.padEnd(12)} ${row(s)}`);
    }
  }
}
console.log(`\nConfigs tried: ${results.length}. Profitable in design: ${results.filter(x => x.s.netPnl > 0).length}.`);

const eligible = results.filter(x => x.s.trades >= 100 && (x.s.profitFactor ?? 0) >= 1.1).sort((a, b) => (b.s.avgR ?? 0) * Math.sqrt(b.s.trades) - (a.s.avgR ?? 0) * Math.sqrt(a.s.trades));
if (!eligible.length) {
  console.log('No config reached ≥ 100 trades and PF ≥ 1.1 in the design period — nothing selected, held-out test not run.');
} else {
  const best = eligible[0];
  console.log(`\nSELECTED on design only: ${best.cfg.name}`);
  console.log(`  design #${main}      ${row(best.s)}`);
  console.log(`  TEST   #${main}      ${row(run(best.cfg, main, test))}   ← untouched`);
  if (cross) { console.log(`  cross  #${cross} des  ${row(run(best.cfg, cross, design))}`); console.log(`  cross  #${cross} test ${row(run(best.cfg, cross, test))}`); }
}
sqliteDb.close();
