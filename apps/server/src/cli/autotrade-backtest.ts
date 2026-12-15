/*
 * Auto-trading Step 2 — strict backtest on Nifty 50 cash stocks (5m entries, 15m trend).
 *   npm run autotrade:backtest -- sync                 download/refresh 5m candles for the universe (≈1 req/s)
 *   npm run autotrade:backtest -- design               tune the a-priori grid on the OLDEST 70% of sessions
 *   npm run autotrade:backtest -- test                 run the selected config ONCE on the LATEST 30% (refuses a re-test)
 *   npm run autotrade:backtest -- report               show stored design/test results and the LIVE gates
 */
import { istDayKey, type Candle } from '@flow/shared';
import { sqliteDb } from '../db/database.js';
import { SahiAuthService } from '../infrastructure/SahiAuthService.js';
import { SahiRestMarketDataProvider } from '../infrastructure/SahiRestMarketDataProvider.js';
import { inBackground } from '../infrastructure/SahiRateLimiter.js';
import { istDayStart, lastCompletedDay, loadCandles, syncCandles } from '../backtest/history.js';
import { loadRiskSettings } from '../trading/settings.js';
import { loadNifty50 } from '../trading/universe.js';
import { buildConfigs, PARAM_GRID, type StrategyParams } from '../trading/strategyV1.js';
import { runPortfolioBacktest, type PortfolioResult } from '../trading/portfolioBacktest.js';
import { evaluateGates } from '../trading/gates.js';

sqliteDb.exec(`CREATE TABLE IF NOT EXISTS autotrade_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, split_key TEXT NOT NULL,
  params_json TEXT NOT NULL, result_json TEXT NOT NULL, created_at INTEGER NOT NULL)`);

const [cmd, ...rest] = process.argv.slice(2);
const HISTORY_FROM = '2024-08-01';
const settings = loadRiskSettings();
const { stocks, unmapped } = loadNifty50();
if (unmapped.length) console.log(`Not in the Sahi scrip master (skipped): ${unmapped.join(', ')}`);

const rupee = (v: number | null | undefined) => (v == null ? '—' : `₹${v.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`);
function printResult(label: string, r: PortfolioResult) {
  const s = r.summary;
  const skipped = r.signals.filter(x => x.outcome === 'SKIPPED');
  const reasons = new Map<string, number>();
  for (const x of skipped) { const key = x.reason.replace(/[\d.,₹]+/g, '#').slice(0, 90); reasons.set(key, (reasons.get(key) ?? 0) + 1); }
  console.log(`\n${label}: ${r.from} → ${r.to} (${r.sessions} sessions)`);
  console.log(`  Trades ${s.trades} · historical win rate ${s.winRate == null ? '—' : `${(s.winRate * 100).toFixed(1)}% (${s.wins} of ${s.trades})`} · profit factor ${s.profitFactor?.toFixed(2) ?? '—'}`);
  console.log(`  Expectancy after charges ${rupee(s.expectancy)}/trade · avg win ${rupee(s.avgWin)} · avg loss ${rupee(s.avgLoss)} · avg R ${s.avgR?.toFixed(2) ?? '—'}`);
  console.log(`  Net ${rupee(s.netPnl)} (gross ${rupee(s.grossPnl)} − charges ${rupee(s.charges)}) · equity ${rupee(r.equityStart)} → ${rupee(r.equityEnd)} · max DD ${r.maxDrawdownPct.toFixed(1)}% · longest losing streak ${s.maxConsecutiveLosses}`);
  console.log(`  Signals with all 7 rules passing: ${r.signals.length} (traded ${r.trades.length}, skipped ${skipped.length})`);
  for (const [k, n] of [...reasons.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6)) console.log(`    skip ×${n}: ${k}`);
}

async function sync() {
  const rest2 = new SahiRestMarketDataProvider(new SahiAuthService());
  const to = istDayStart(lastCompletedDay()) + 86_399_999;
  let k = 0; const failed: string[] = [];
  const lastDayStart = istDayStart(lastCompletedDay());
  for (const s of stocks) {
    k++;
    // Resume: skip stocks whose cache already reaches the last completed session.
    const newest = (sqliteDb.prepare(`SELECT MAX(timestamp) AS t, COUNT(*) AS n FROM candles WHERE instrument_id=? AND size='5m'`).get(s.instrumentId) as { t: number | null; n: number });
    if (newest.t != null && newest.t >= lastDayStart && newest.n > 30_000 && !rest.includes('--full')) { console.log(`[${k}/${stocks.length}] ${s.symbol}: cached (${newest.n} candles)`); continue; }
    try {
      const n = await inBackground(() => syncCandles(rest2, s.instrumentId, '5m', istDayStart(HISTORY_FROM), to));
      console.log(`[${k}/${stocks.length}] ${s.symbol}: ${n} candles`);
    } catch (error) {
      failed.push(s.symbol);
      console.log(`[${k}/${stocks.length}] ${s.symbol}: FAILED (${String(error).slice(0, 120)}) — re-run "sync" to resume`);
    }
  }
  if (failed.length) console.log(`Failed: ${failed.join(', ')}`);
}

function loadData(): { data: Map<number, Candle[]>; sessions: string[] } {
  const to = istDayStart(lastCompletedDay()) + 86_399_999;
  const data = new Map(stocks.map(s => [s.instrumentId, loadCandles(s.instrumentId, '5m', istDayStart(HISTORY_FROM), to)]));
  const counts = new Map<string, number>();
  for (const list of data.values()) for (const day of new Set(list.map(c => istDayKey(c.timestamp)))) counts.set(day, (counts.get(day) ?? 0) + 1);
  // A session counts when most of the universe has data for it.
  const sessions = [...counts.entries()].filter(([, n]) => n >= stocks.length * 0.8).map(([d]) => d).sort();
  return { data, sessions };
}

function split(sessions: string[]) {
  const cut = Math.floor(sessions.length * 0.7);
  // The first 5 sessions only warm up indicators (EMA, ATR, 15m trend).
  return { design: { from: sessions[5], to: sessions[cut - 1] }, test: { from: sessions[cut], to: sessions.at(-1)! }, key: `${sessions[0]}|${sessions[cut]}|${sessions.at(-1)}` };
}

const run = (p: StrategyParams, data: Map<number, Candle[]>, period: { from: string; to: string }) =>
  runPortfolioBacktest({ universe: stocks, data, configs: buildConfigs(p, settings), settings, from: period.from, to: period.to });

// The Sahi rate limiter waits on unref'd timers; keep the process alive while background requests are queued.
const keepAlive = setInterval(() => {}, 1 << 30);
if (cmd === 'sync') await sync();
else if (cmd === 'design' || cmd === 'test' || cmd === 'report') {
  const { data, sessions } = loadData();
  if (sessions.length < 60) { console.error(`Only ${sessions.length} sessions with data — run "sync" first.`); process.exit(1); }
  const sp = split(sessions);
  console.log(`Universe ${stocks.length} Nifty 50 stocks · ${sessions.length} sessions ${sessions[0]} → ${sessions.at(-1)} · design ${sp.design.from} → ${sp.design.to} · TEST ${sp.test.from} → ${sp.test.to}`);
  console.log(`Risk: capital ₹${settings.capital}, ${settings.riskPerTradePct}%/trade, min R:R ${settings.minRewardRisk} after charges, slippage ${settings.slippagePct}%/side, charges ${settings.charges.preset} (UNVERIFIED for Sahi)`);
  const designRow = sqliteDb.prepare(`SELECT * FROM autotrade_runs WHERE kind='DESIGN' AND split_key=? ORDER BY id DESC LIMIT 1`).get(sp.key) as { params_json: string; result_json: string } | undefined;
  const testRow = sqliteDb.prepare(`SELECT * FROM autotrade_runs WHERE kind='TEST' AND split_key=? ORDER BY id DESC LIMIT 1`).get(sp.key) as { params_json: string; result_json: string; created_at: number } | undefined;

  if (cmd === 'design') {
    const t0 = Date.now();
    const rows: { p: StrategyParams; r: PortfolioResult }[] = [];
    for (const p of PARAM_GRID) {
      const r = run(p, data, sp.design);
      rows.push({ p, r });
      const s = r.summary;
      console.log(`  ${p.targetR}R · OB ${p.impulseAtr}×ATR · sweep/BOS ≤${p.within}: ${s.trades} trades, win ${s.winRate == null ? '—' : (s.winRate * 100).toFixed(0) + '%'}, PF ${s.profitFactor?.toFixed(2) ?? '—'}, expectancy ${rupee(s.expectancy)}, DD ${r.maxDrawdownPct.toFixed(1)}% (${Math.round((Date.now() - t0) / 1000)} s)`);
    }
    const eligible = rows.filter(x => x.r.summary.trades >= 30).sort((a, b) => (b.r.summary.expectancy ?? -Infinity) - (a.r.summary.expectancy ?? -Infinity));
    const best = eligible[0] ?? [...rows].sort((a, b) => b.r.summary.trades - a.r.summary.trades)[0];
    printResult(`DESIGN (selected: ${best.p.targetR}R · OB ${best.p.impulseAtr}×ATR · sweep/BOS ≤${best.p.within})`, best.r);
    sqliteDb.prepare(`INSERT INTO autotrade_runs(kind, split_key, params_json, result_json, created_at) VALUES ('DESIGN', ?, ?, ?, ?)`)
      .run(sp.key, JSON.stringify(best.p), JSON.stringify({ grid: rows.map(x => ({ p: x.p, summary: x.r.summary, dd: x.r.maxDrawdownPct })), selected: { summary: best.r.summary, dd: best.r.maxDrawdownPct } }), Date.now());
  } else if (cmd === 'test') {
    if (!designRow) { console.error('Run "design" first.'); process.exit(1); }
    if (testRow && !rest.includes('--allow-retest')) {
      console.error(`The unseen 30% was already used on ${new Date(testRow.created_at).toISOString()} — it is no longer unseen. Not re-running (use "report").`);
      process.exit(1);
    }
    const p = JSON.parse(designRow.params_json) as StrategyParams;
    const r = run(p, data, sp.test);
    printResult(`TEST on unseen 30% (${p.targetR}R · OB ${p.impulseAtr}×ATR · sweep/BOS ≤${p.within})`, r);
    sqliteDb.prepare(`INSERT INTO autotrade_runs(kind, split_key, params_json, result_json, created_at) VALUES ('TEST', ?, ?, ?, ?)`)
      .run(sp.key, JSON.stringify(p), JSON.stringify({ summary: r.summary, dd: r.maxDrawdownPct, trades: r.trades, signals: r.signals.slice(0, 2000) }), Date.now());
    const g = evaluateGates({ summary: r.summary, maxDrawdownPct: r.maxDrawdownPct }, null);
    console.log(`\nLIVE gates: ${g.open ? 'OPEN' : 'LOCKED'}`);
    for (const c of g.checks) console.log(`  ${c.ok ? '✔' : '✘'} ${c.rule}: ${c.detail}`);
  } else {
    if (designRow) console.log('Design (stored):', designRow.params_json, JSON.stringify(JSON.parse(designRow.result_json).selected.summary));
    if (testRow) {
      const t = JSON.parse(testRow.result_json) as { summary: PortfolioResult['summary']; dd: number };
      console.log('Test (stored):', JSON.stringify(t.summary));
      const g = evaluateGates({ summary: t.summary, maxDrawdownPct: t.dd }, null);
      for (const c of g.checks) console.log(`  ${c.ok ? '✔' : '✘'} ${c.rule}: ${c.detail}`);
    }
  }
} else {
  console.error('Commands: sync | design | test | report');
  process.exit(1);
}
clearInterval(keepAlive);
sqliteDb.close();
