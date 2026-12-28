// Steps 3-5: applies costs/slippage to out/raw_trades.json and writes trades CSVs, SVG charts and REPORT.md.
// Usage: npx tsx backtest_cvd_orb/src/report.ts
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, costRates, rules } from './config.js';
import { roundTripCharges, maxDrawdown, longestLosingStreak, profitFactor, rng, bootstrapMeanCI, range, firstCloseOutside, walkExit,
  ORB60_SIGNAL_ROWS, ORB15_SIGNAL_ROWS, R0915, R1014, R0929, R1514, type Bars } from './rules.js';
import { istMinute } from './tar.js';
import type { RawTrade } from './run.js';

const OUT = path.join(ROOT, 'out');
const raw = JSON.parse(fs.readFileSync(path.join(OUT, 'raw_trades.json'), 'utf8'));
const all: RawTrade[] = raw.trades;
const SLIPS: number[] = rules.slippageScenariosPremiumPointsPerSide;
const MAIN_SLIP = 1;

// ---------- costs ----------
interface Costed extends RawTrade { slip: number; scenario: string; grossRs: number; chargesRs: number; slipRs: number; netRs: number; premNetPts: number }
function cost(t: RawTrade, slip: number, scenario: 'base' | 'alt' = 'base'): Costed {
  const buy = t.optEntry + slip, sell = Math.max(0, t.optExit - slip);
  const ch = roundTripCharges(buy, sell, t.lot, costRates(t.date, scenario));
  const grossRs = (t.optExit - t.optEntry) * t.lot;
  const slipRs = grossRs - (sell - buy) * t.lot;
  return { ...t, slip, scenario, grossRs, chargesRs: ch.total, slipRs, netRs: (sell - buy) * t.lot - ch.total, premNetPts: sell - buy };
}

// ---------- selections ----------
const pick = (setup: string, variant: string, from: string, to: string, side: 'SIGNAL' | 'MIRROR' = 'SIGNAL') =>
  all.filter((t) => t.setup === setup && t.variant === variant && t.side === side && t.date >= from && t.date <= to);
const mirrors = new Map(all.filter((m) => m.side === 'MIRROR').map((m) => [`${m.setup}/${m.variant}/${m.date}`, m]));
const pairOf = (t: RawTrade) => mirrors.get(`${t.setup}/${t.variant}/${t.date}`);

interface Period { id: string; label: string; setup: 'ORB60' | 'ORB15'; variant: string; from: string; to: string; note: string; primary: boolean }
const P: Period[] = [
  { id: 'orb60_primary', label: 'ORB60 primary', setup: 'ORB60', variant: 'base', from: '2021-11-17', to: '2024-12-25', note: 'rules fixed, no tuning; close-based', primary: true },
  { id: 'orb60_seen', label: 'ORB60 secondary (ALREADY SEEN)', setup: 'ORB60', variant: 'base', from: '2024-12-26', to: '2026-11-13', note: 'ALREADY SEEN — not used for the verdict', primary: false },
  { id: 'orb60mid_primary', label: 'ORB60 mid-range stop, primary', setup: 'ORB60', variant: 'mid', from: '2021-11-17', to: '2024-12-25', note: 'the one extra variation; reported separately, not a headline', primary: false },
  { id: 'orb60mid_seen', label: 'ORB60 mid-range stop, secondary (ALREADY SEEN)', setup: 'ORB60', variant: 'mid', from: '2024-12-26', to: '2026-11-13', note: 'ALREADY SEEN', primary: false },
  { id: 'orb15_primary', label: 'ORB15 primary (Sahi 1m OHLC)', setup: 'ORB15', variant: 'ohlc', from: '2024-08-16', to: '2026-09-27', note: 'stop/target touches from Sahi 1m high/low', primary: true },
  { id: 'orb15_biased', label: 'ORB15 secondary — BIASED: touches inside a minute are invisible', setup: 'ORB15', variant: 'close', from: '2021-11-17', to: '2024-08-15', note: 'close-based; BIASED', primary: false },
  { id: 'orb15_seen', label: 'ORB15 secondary (ALREADY SEEN)', setup: 'ORB15', variant: 'ohlc', from: '2026-09-28', to: '2026-11-13', note: 'ALREADY SEEN', primary: false },
];

// ---------- statistics ----------
const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
const mean = (a: number[]) => (a.length ? sum(a) / a.length : NaN);
function stats(ts: RawTrade[], slip: number, scenario: 'base' | 'alt' = 'base') {
  const c = ts.map((t) => cost(t, slip, scenario));
  const net = c.map((x) => x.netRs), pts = c.map((x) => x.points);
  const wins = net.filter((x) => x > 0), losses = net.filter((x) => x <= 0);
  const sortedDesc = [...net].sort((a, b) => b - a);
  return {
    n: c.length, winRate: c.length ? (wins.length / c.length) * 100 : NaN,
    avgPts: mean(pts), totalPts: sum(pts), ptsCI: bootstrapMeanCI(pts, 2000, 7), premPts: mean(c.map((x) => x.premNetPts)),
    avgWin: mean(wins), avgLoss: mean(losses), expectancy: mean(net), pf: profitFactor(net), netTotal: sum(net),
    gross: sum(c.map((x) => x.grossRs)), charges: sum(c.map((x) => x.chargesRs)), slipRs: sum(c.map((x) => x.slipRs)),
    maxDD: maxDrawdown(net), streak: longestLosingStreak(net), withoutBest5: sum(sortedDesc.slice(5)),
    ptsWinRate: c.length ? (pts.filter((x) => x > 0).length / c.length) * 100 : NaN, ptsPF: profitFactor(pts),
  };
}
/** Random direction: same days/entries, direction chosen by coin flip, same stop distance and exit (1,000 seeded runs). */
function randomBaseline(ts: RawTrade[], slip: number, runs = 1000) {
  const pairs = ts.map((t) => [cost(t, slip).netRs, cost(pairOf(t) ?? t, slip).netRs]);
  const r = rng(12345), totals: number[] = [];
  for (let k = 0; k < runs; k++) totals.push(sum(pairs.map((p) => p[r() < 0.5 ? 0 : 1])));
  totals.sort((a, b) => a - b);
  const actual = sum(pairs.map((p) => p[0]));
  return { actual, beatsPct: (totals.filter((x) => x < actual).length / runs) * 100, p50: totals[runs >> 1], p95: totals[Math.floor(runs * 0.95)] };
}
function fixedDirection(ts: RawTrade[], dir: 'LONG' | 'SHORT', slip: number) {
  const chosen = ts.map((t) => (t.dir === dir ? t : pairOf(t) ?? t));
  return stats(chosen, slip);
}

// ---------- formatting ----------
const rs = (x: number) => (Number.isFinite(x) ? `${x < 0 ? '−' : ''}₹${Math.abs(Math.round(x)).toLocaleString('en-IN')}` : '–');
const f = (x: number, d = 1) => (Number.isFinite(x) ? x.toFixed(d).replace('-', '−') : x === Infinity ? '∞' : '–');
const pctS = (x: number) => (Number.isFinite(x) ? `${x.toFixed(1)} %` : '–');
function groupTable(ts: RawTrade[], keyFn: (t: RawTrade) => string, title: string) {
  const g = new Map<string, RawTrade[]>();
  for (const t of ts) { const k = keyFn(t); (g.get(k) ?? g.set(k, []).get(k)!).push(t); }
  const rows = [...g.entries()].sort((a, b) => a[0].localeCompare(b[0], 'en', { numeric: true }));
  let s = `| ${title} | Trades | Avg index pts | Win % (net ₹) | Expectancy | PF | Net P&L |\n|---|---|---|---|---|---|---|\n`;
  for (const [k, a] of rows) { const x = stats(a, MAIN_SLIP); s += `| ${k} | ${x.n} | ${f(x.avgPts)} | ${pctS(x.winRate)} | ${rs(x.expectancy)} | ${f(x.pf, 2)} | ${rs(x.netTotal)} |\n`; }
  return s;
}
const vixBucket = (v: number | null) => (v == null ? 'n/a' : v < 12 ? 'a) < 12' : v < 15 ? 'b) 12–15' : v < 20 ? 'c) 15–20' : 'd) ≥ 20');
const WD_ORDER: Record<string, string> = { Mon: '1 Mon', Tue: '2 Tue', Wed: '3 Wed', Thu: '4 Thu', Fri: '5 Fri' };

// ---------- charts (static SVG, one series, light surface) ----------
function chartSvg(file: string, title: string, ts: RawTrade[], seenFrom: string | null) {
  const c = ts.map((t) => cost(t, MAIN_SLIP));
  let eq = 0, peak = 0; const pts = c.map((x) => { eq += x.netRs; peak = Math.max(peak, eq); return { d: x.date, eq, dd: eq - peak }; });
  const W = 900, H = 430, L = 78, R = 16, T = 52, eqH = 220, gap = 36, ddH = 90;
  const n = pts.length || 1, X = (i: number) => L + (i / Math.max(1, n - 1)) * (W - L - R);
  const eMin = Math.min(0, ...pts.map((p) => p.eq)), eMax = Math.max(0, ...pts.map((p) => p.eq));
  const ddMin = Math.min(-1, ...pts.map((p) => p.dd));
  const YE = (v: number) => T + (1 - (v - eMin) / (eMax - eMin || 1)) * eqH, YD = (v: number) => T + eqH + gap + (v / ddMin) * ddH;
  const ticks = (lo: number, hi: number, k = 4) => { const step = niceStep((hi - lo) / k); const a: number[] = []; for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) a.push(v); return a; };
  let s = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="system-ui,Segoe UI,sans-serif" font-size="12">\n<rect width="${W}" height="${H}" fill="#ffffff"/>\n`;
  s += `<text x="${L}" y="22" fill="#191919" font-size="14" font-weight="600">${title.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</text>\n`;
  const si = seenFrom ? pts.findIndex((p) => p.d >= seenFrom) : -1;
  if (si >= 0) {
    s += `<rect x="${X(si)}" y="${T}" width="${W - R - X(si)}" height="${eqH + gap + ddH}" fill="#efefef"/>\n`;
    s += `<text x="${W - R}" y="${T - 6}" text-anchor="end" fill="#666666">shaded: ALREADY SEEN (not used for the verdict)</text>\n`;
  }
  s += `<text x="${L}" y="${T - 6}" fill="#666666">cumulative net ₹, 1 lot, 1 pt slippage/side, trade by trade</text>\n`;
  for (const v of ticks(eMin, eMax)) s += `<line x1="${L}" x2="${W - R}" y1="${YE(v)}" y2="${YE(v)}" stroke="#e6e6e6"/><text x="${L - 6}" y="${YE(v) + 4}" text-anchor="end" fill="#666666">${rs(v)}</text>\n`;
  s += `<line x1="${L}" x2="${W - R}" y1="${YE(0)}" y2="${YE(0)}" stroke="#999999"/>\n`;
  s += `<polyline fill="none" stroke="#257de0" stroke-width="2" stroke-linejoin="round" points="${pts.map((p, i) => `${X(i).toFixed(1)},${YE(p.eq).toFixed(1)}`).join(' ')}"/>\n`;
  s += `<text x="${L}" y="${T + eqH + 24}" fill="#191919" font-weight="600">Drawdown</text>\n`;
  for (const v of ticks(ddMin, 0, 2)) s += `<line x1="${L}" x2="${W - R}" y1="${YD(v)}" y2="${YD(v)}" stroke="#e6e6e6"/><text x="${L - 6}" y="${YD(v) + 4}" text-anchor="end" fill="#666666">${rs(v)}</text>\n`;
  s += `<polygon fill="#84b9f3" points="${X(0)},${YD(0)} ${pts.map((p, i) => `${X(i).toFixed(1)},${YD(p.dd).toFixed(1)}`).join(' ')} ${X(n - 1)},${YD(0)}"/>\n`;
  const years = [...new Set(pts.map((p) => p.d.slice(0, 4)))];
  let lastX = -Infinity;
  for (const y of years) {
    const i = pts.findIndex((p) => p.d.startsWith(y)), x = X(i);
    if (x - lastX < 44) continue; // skip a year label that would collide with the previous one
    lastX = x;
    s += `<text x="${x}" y="${H - 8}" fill="#666666">${y}</text><line x1="${x}" x2="${x}" y1="${T + eqH + gap + ddH}" y2="${T + eqH + gap + ddH + 5}" stroke="#999999"/>\n`;
  }
  s += `</svg>\n`;
  fs.writeFileSync(path.join(OUT, file), s);
}
function niceStep(x: number) { const p = Math.pow(10, Math.floor(Math.log10(Math.max(1e-9, x)))); const m = x / p; return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p; }

// ---------- CSV ----------
function writeCsv(file: string, rows: { period: string; t: RawTrade }[]) {
  const head = ['period', 'date', 'weekday', 'direction', 'signal_time', 'spot_entry', 'stop', 'target', 'exit_reason', 'spot_exit_row', 'spot_exit', 'index_points',
    'option_symbol', 'lot', 'entry_row', 'entry_delay_min', 'option_entry', 'exit_row', 'exit_delay_min', 'option_exit', 'exit_flag',
    'gross_rs', 'costs_rs_slip1', 'net_rs_slip0.5', 'net_rs_slip1', 'net_rs_slip2', 'cvd', 'expiry_day', 'vix_prev_close'];
  const lines = [head.join(',')];
  for (const { period, t } of rows) {
    const c1 = cost(t, 1);
    lines.push([period, t.date, t.weekday, t.dir, t.signalRow, t.spotEntry.toFixed(2), t.stop.toFixed(2), t.target?.toFixed(2) ?? '', t.reason, t.spotExitRow, t.spotExit.toFixed(2), t.points.toFixed(2),
      t.symbol, t.lot, t.entryRow, t.entryDelay, t.optEntry, t.exitRow, t.exitDelay, t.optExit, t.exitFlag,
      c1.grossRs.toFixed(2), (c1.chargesRs + c1.slipRs).toFixed(2), cost(t, 0.5).netRs.toFixed(2), c1.netRs.toFixed(2), cost(t, 2).netRs.toFixed(2), 'NOT AVAILABLE', t.isExpiry ? 'Y' : 'N', t.vix ?? ''].join(','));
  }
  fs.writeFileSync(path.join(OUT, file), lines.join('\n') + '\n');
}

// ---------- robustness: close-based vs Sahi OHLC (ORB60, from 2024-08-16) ----------
function compareVariants(a: string, b: string, setup: string) {
  const A = new Map(all.filter((t) => t.setup === setup && t.variant === a && t.side === 'SIGNAL').map((t) => [t.date, t]));
  const B = new Map(all.filter((t) => t.setup === setup && t.variant === b && t.side === 'SIGNAL').map((t) => [t.date, t]));
  const ohlcDays = new Set(raw.sessionsWithSahi ?? []);
  const days = [...new Set([...B.keys(), ...[...A.keys()].filter((d) => d >= '2024-08-16')])].sort();
  let signalChange = 0, dirChange = 0, exitChange = 0, both = 0, absDiff = 0, diffSum = 0, onlyA = 0, onlyB = 0, signalTimeChange = 0;
  for (const d of days) {
    const x = A.get(d), y = B.get(d);
    if (!x && !y) continue;
    if (!x || !y) { signalChange++; if (x) onlyA++; else onlyB++; continue; }
    both++;
    if (x.signalRow !== y.signalRow) signalTimeChange++;
    if (x.dir !== y.dir) { dirChange++; continue; }
    if (x.reason !== y.reason || x.exitRow !== y.exitRow) exitChange++;
    absDiff += Math.abs(y.points - x.points); diffSum += y.points - x.points;
  }
  void ohlcDays;
  return { days: days.length, both, signalChange, onlyA, onlyB, signalTimeChange, dirChange, exitChange, meanAbsPtsChange: absDiff / Math.max(1, both - dirChange), totalPtsChange: diffSum };
}

// ---------- reference check: 24 Dec 2026 on Sahi spot ----------
function referenceCheck(date: string) {
  const j = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'sahi_nifty_1m.json'), 'utf8'));
  const b: Bars = { open: [], high: [], low: [], close: [] };
  for (const [ms, o, h, l, c] of j.candles as number[][]) {
    if (new Date(ms + 19800000).toISOString().slice(0, 10) !== date) continue;
    const m = istMinute(ms / 1000); if (m >= 930) continue;
    b.open![m] = o / 100; b.high![m] = h / 100; b.low![m] = l / 100; b.close[m] = c / 100;
  }
  const out: string[] = [];
  for (const useOhlc of [false, true]) {
    const r = range(b, R0915, R1014, useOhlc)!;
    const s = firstCloseOutside(b, ORB60_SIGNAL_ROWS, r.hi, r.lo);
    const lbl = useOhlc ? 'Sahi OHLC' : 'close-based';
    if (!s) { out.push(`- ORB60 (${lbl}): range ${r.lo.toFixed(2)}–${r.hi.toFixed(2)}; no hourly close outside the range → no trade.`); continue; }
    const stop = s.dir === 'LONG' ? r.lo : r.hi, e = b.close[s.row]!;
    const ex = walkExit(b, s.dir, s.row + 1, R1514, stop, null, useOhlc);
    out.push(`- ORB60 (${lbl}): range ${r.lo.toFixed(2)}–${r.hi.toFixed(2)}; signal ${s.dir} at the ${hhmmS(s.row)} row close ${e.toFixed(2)}; stop ${stop.toFixed(2)}; exit ${ex.reason} at ${hhmmS(ex.row)} (${ex.spotExit.toFixed(2)}) → ${(s.dir === 'LONG' ? 1 : -1) * (ex.spotExit - e) >= 0 ? '+' : ''}${((s.dir === 'LONG' ? 1 : -1) * (ex.spotExit - e)).toFixed(2)} index pts.`);
  }
  for (const useOhlc of [false, true]) {
    const r = range(b, R0915, R0929, useOhlc)!;
    const s = firstCloseOutside(b, ORB15_SIGNAL_ROWS, r.hi, r.lo);
    const lbl = useOhlc ? 'Sahi OHLC' : 'close-based';
    if (!s) { out.push(`- ORB15 (${lbl}): no 2-minute close outside ${r.lo.toFixed(2)}–${r.hi.toFixed(2)}.`); continue; }
    const e = b.close[s.row]!, sg = s.dir === 'LONG' ? 1 : -1;
    const ex = walkExit(b, s.dir, s.row + 1, R1514, e - sg * 31, e + sg * 62, useOhlc);
    out.push(`- ORB15 (${lbl}): range ${r.lo.toFixed(2)}–${r.hi.toFixed(2)}; signal ${s.dir} at the ${hhmmS(s.row)} row close ${e.toFixed(2)}; exit ${ex.reason} at ${hhmmS(ex.row)} (${ex.spotExit.toFixed(2)}) → ${(sg * (ex.spotExit - e)).toFixed(2)} index pts.`);
  }
  return out.join('\n');
}
const hhmmS = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

// ---------- verdict ----------
function verdict(ts: RawTrade[]) {
  const x = stats(ts, MAIN_SLIP), rb = randomBaseline(ts, MAIN_SLIP);
  const checks = [
    { name: 'expectancy > 0 after costs at 1 pt slippage', ok: x.expectancy > 0, v: rs(x.expectancy) },
    { name: 'profit factor ≥ 1.2', ok: x.pf >= 1.2, v: f(x.pf, 2) },
    { name: '≥ 100 trades', ok: x.n >= 100, v: String(x.n) },
    { name: 'beats ≥ 95 % of random-direction runs', ok: rb.beatsPct >= 95, v: `${f(rb.beatsPct, 1)} %` },
    { name: 'profitable without its best 5 trades', ok: x.withoutBest5 > 0, v: rs(x.withoutBest5) },
  ];
  const v = x.n < 100 ? 'INCONCLUSIVE' : checks.every((c) => c.ok) ? 'PASS' : 'FAIL';
  return { v, checks };
}

// ---------- build ----------
let md = '';
const w = (s = '') => { md += s + '\n'; };
const setsBy = Object.fromEntries(P.map((p) => [p.id, pick(p.setup, p.variant, p.from, p.to)]));
const v60 = verdict(setsBy.orb60_primary), v15 = verdict(setsBy.orb15_primary);

w('# REPORT — NIFTY first-hour CVD / ORB60 / ORB15 / ORB60+CVD');
w();
w(`Generated ${new Date().toISOString().slice(0, 10)} from \`out/raw_trades.json\` (${raw.sessions} regular sessions ${raw.firstSession} → ${raw.lastSession}). Backtest only — no orders, no broker order APIs.`);
w('Re-run: `npx tsx backtest_cvd_orb/src/run.ts <data-v1 dir>` then `npx tsx backtest_cvd_orb/src/report.ts`. Tests: `npx vitest run --root backtest_cvd_orb`.');
w();
w('## Verdicts');
w();
w('| Setup | Verdict | Basis |');
w('|---|---|---|');
w('| 1. First-hour CVD | **NOT TESTABLE** | No aggressor volume, no ticks, no futures for any date (DATA_REPORT §7). PROXY not run, per instruction. |');
w(`| 2. ORB60 | **${v60.v}** | Primary period 2021-11-17 → 2024-12-25, rules fixed, close-based, 1 pt slippage/side |`);
w(`| 3. ORB15 | **${v15.v}** | Primary period 2024-08-16 → 2026-09-27 on Sahi 1m OHLC, 1 pt slippage/side |`);
w('| 4. ORB60 + CVD filter | **NOT TESTABLE** | Same reason as Setup 1 |');
w();
for (const [name, v] of [['ORB60', v60], ['ORB15', v15]] as const) {
  w(`**${name} verdict checks (primary period):**`);
  w();
  w('| Check | Result | Value |'); w('|---|---|---|');
  for (const c of v.checks) w(`| ${c.name} | ${c.ok ? 'yes' : '**no**'} | ${c.v} |`);
  w();
}
w('Verdict rule: PASS only if, on the primary test period, expectancy > 0 after costs at 1 premium point slippage per side, profit factor ≥ 1.2, ≥ 100 trades, it beats 95 % of random-direction runs, and it stays profitable without its best 5 trades. INCONCLUSIVE if data or trade count is insufficient. Otherwise FAIL.');
w();

w('## How the test was run');
w();
w('- **Data:** Dhan NIFTY weekly-options dataset (1-minute, ATM±10, nearest weekly expiry; candle labels = OPEN time, `spot` = minute close) for price levels and option fills; Sahi NIFTY 1-minute OHLC from 2024-08-16 (first available Sahi date) for ORB15 primary and the ORB60 robustness check; Sahi India VIX daily (previous trading day\'s close, known at the open) for regimes; Sahi NIFTY daily as the trading calendar.');
w('- **ORB60:** range = spot closes of rows 09:15–10:14. Signal checks at the 11:14, 12:14, 13:14 and 14:14 row closes (first close outside wins; the 14:14 check is the 13:15 hourly candle → 14:15 entry). Stop = opposite side of the range, triggered by the first minute CLOSE at/beyond it; the spot reference is that close (worse than the level when it closes through). Time exit at the 15:15 row (spot reference = 15:14 close).');
w('- **ORB15:** range = rows 09:15–09:29. 2-minute candles aligned to 09:30 ([09:30,09:31], …); the last one closes at 14:44 (≤ 14:45). Stop 31 / target 62 index points from the signal close. Primary (Sahi OHLC): a candle opening beyond the stop fills at its open (gap, worse); a candle touching both stop and target counts as the stop (no finer data); a target fills at the level. Close-based secondary: a close at/beyond the level triggers.');
w('- **Options:** buy the ATM strike (nearest 50 to spot at the signal close) of the nearest weekly expiry — CE for long, PE for short — at the OPEN of the next row; follow the same strike across the rolling series; exit at the OPEN of the row after the stop/target minute, or the 15:15 row. A zero-volume entry/exit row waits up to 5 minutes for a traded row (delays logged in the CSV). Option high/low is never used.');
w('- **Rupees:** one lot, lot size of the traded contract by its expiry (config/market_rules.json). Net = (exit − slippage − (entry + slippage)) × lot − statutory charges. Charges: STT on the sell side, NSE transaction charge both sides, SEBI fee, stamp duty on the buy side, GST 18 % on brokerage + exchange + SEBI, brokerage ₹20/order (ASSUMPTION).');
w('- **Random-direction baseline:** on the same days and entry times, direction by seeded coin flip, 1,000 runs. The opposite-direction trade uses the same stop **distance** mirrored (using "the opposite side of the range" for a counter-trend entry would stop it out at once, an unfairly weak baseline) and the same exit rule.');
w(`- **Exit flags:** ${all.filter((t) => t.side === 'SIGNAL' && t.exitFlag === 'LTP').length} signal-trade exits had no traded row within 5 minutes and used the last traded price (flag LTP, listed in the CSVs); ${all.filter((t) => t.side === 'SIGNAL' && t.exitFlag === 'INTRINSIC').length} exits were valued at intrinsic value (strike outside ATM±10) — so totals "with and without" them are identical. Skipped entries (no traded row within 5 minutes): ${raw.skipped.filter((s: any) => s.side !== '-').length}.`);
w();

function periodSection(p: Period, chartFile?: string) {
  const ts = setsBy[p.id];
  w(`### ${p.label}`);
  w();
  w(`${p.from} → ${p.to} · ${p.note}`);
  w();
  if (!ts.length) { w('No trades.'); w(); return; }
  w('**Index points (spot reference, no costs):**');
  const s1 = stats(ts, MAIN_SLIP);
  w();
  w(`| Trades | Avg pts/trade | 95 % bootstrap CI | Total pts | Win % (pts) | PF (pts) |`); w('|---|---|---|---|---|---|');
  w(`| ${s1.n} | ${f(s1.avgPts)} | ${f(s1.ptsCI[0])} … ${f(s1.ptsCI[1])} | ${f(s1.totalPts, 0)} | ${pctS(s1.ptsWinRate)} | ${f(s1.ptsPF, 2)} |`);
  w();
  w('**Option P&L, one lot (real option prices):**');
  w();
  w('| Slippage/side | Win % | Avg win | Avg loss | Expectancy | PF | Net P&L | Gross | Charges | Slippage ₹ | Max DD | Longest losing streak | Net without best 5 |');
  w('|---|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const sl of SLIPS) { const x = stats(ts, sl); w(`| ${sl} | ${pctS(x.winRate)} | ${rs(x.avgWin)} | ${rs(x.avgLoss)} | ${rs(x.expectancy)} | ${f(x.pf, 2)} | ${rs(x.netTotal)} | ${rs(x.gross)} | ${rs(x.charges)} | ${rs(x.slipRs)} | ${rs(x.maxDD)} | ${x.streak} | ${rs(x.withoutBest5)} |`); }
  const alt = stats(ts, MAIN_SLIP, 'alt');
  w();
  w(`Cost sensitivity (1 pt): net ${rs(s1.netTotal)} with base exchange charges, ${rs(alt.netTotal)} with the alternative plausible rates (see Costs).`);
  const rb = randomBaseline(ts, MAIN_SLIP), lg = fixedDirection(ts, 'LONG', MAIN_SLIP), sh = fixedDirection(ts, 'SHORT', MAIN_SLIP);
  w();
  w('| Baseline (1 pt) | Net P&L | Note |'); w('|---|---|---|');
  w(`| This setup | ${rs(rb.actual)} | beats ${f(rb.beatsPct, 1)} % of 1,000 random-direction runs |`);
  w(`| Random direction | median ${rs(rb.p50)} | 95th percentile ${rs(rb.p95)} |`);
  w(`| Always long (CE) | ${rs(lg.netTotal)} | PF ${f(lg.pf, 2)}, expectancy ${rs(lg.expectancy)} |`);
  w(`| Always short (PE) | ${rs(sh.netTotal)} | PF ${f(sh.pf, 2)}, expectancy ${rs(sh.expectancy)} |`);
  w();
  if (chartFile) { w(`![${p.label} equity and drawdown](out/${chartFile})`); w(); }
  w('<details><summary>Breakdowns (1 pt slippage)</summary>'); w();
  w(groupTable(ts, (t) => t.date.slice(0, 4), 'Year'));
  w(groupTable(ts, (t) => (t.type === 'CE' ? 'Call (long)' : 'Put (short)'), 'Side'));
  w(groupTable(ts, (t) => WD_ORDER[t.weekday] ?? t.weekday, 'Weekday'));
  w(groupTable(ts, (t) => (t.isExpiry ? 'Expiry day' : 'Non-expiry day'), 'Expiry'));
  w(groupTable(ts, (t) => vixBucket(t.vix), 'India VIX (prev close)'));
  w(groupTable(ts, (t) => t.reason, 'Exit reason'));
  w('</details>'); w();
}

w('## ORB60 (Setup 2)'); w();
chartSvg('equity_orb60.svg', 'ORB60 — cumulative net P&L, 1 lot (primary, then ALREADY SEEN)', pick('ORB60', 'base', '2021-11-17', '2026-11-13'), '2024-12-26');
periodSection(P[0], 'equity_orb60.svg');
periodSection(P[1]);
w('### Side by side'); w();
w('| Period | Trades | Avg pts | Expectancy (1 pt) | PF | Net P&L | Max DD |'); w('|---|---|---|---|---|---|---|');
for (const id of ['orb60_primary', 'orb60_seen', 'orb60mid_primary', 'orb60mid_seen']) { const p = P.find((x) => x.id === id)!; const x = stats(setsBy[id], MAIN_SLIP); w(`| ${p.label} | ${x.n} | ${f(x.avgPts)} | ${rs(x.expectancy)} | ${f(x.pf, 2)} | ${rs(x.netTotal)} | ${rs(x.maxDD)} |`); }
w();
w('### Extra variation: stop at the middle of the range (reported separately, not chosen as headline)'); w();
chartSvg('equity_orb60_midstop.svg', 'ORB60 mid-range stop — cumulative net P&L, 1 lot', pick('ORB60', 'mid', '2021-11-17', '2026-11-13'), '2024-12-26');
periodSection(P[2], 'equity_orb60_midstop.svg');
periodSection(P[3]);
w('### Robustness'); w();
const cmp = compareVariants('base', 'ohlc', 'ORB60');
w(`**Close-based vs Sahi OHLC (2024-08-16 → 2026-11-13, ${cmp.days} sessions with a signal in either):** OHLC range = Sahi high/low of 09:15–10:14; OHLC stop = first Sahi low/high touch (gap opens fill at the open).`);
w();
w('| Measure | Value |'); w('|---|---|');
w(`| Days where a signal appears in only one version | ${cmp.signalChange} (close-only ${cmp.onlyA}, OHLC-only ${cmp.onlyB}) |`);
w(`| Days with a signal in both | ${cmp.both} |`);
w(`| … signal at a different hour | ${cmp.signalTimeChange} |`);
w(`| … opposite direction | ${cmp.dirChange} |`);
w(`| … same direction, different exit (reason or minute) | ${cmp.exitChange} |`);
w(`| Mean absolute change in index points (same-direction days) | ${f(cmp.meanAbsPtsChange)} |`);
w(`| Total index-point change (OHLC − close) | ${f(cmp.totalPtsChange, 0)} |`);
w();
const oA = stats(pick('ORB60', 'base', '2024-08-16', '2026-11-13'), MAIN_SLIP), oB = stats(pick('ORB60', 'ohlc', '2024-08-16', '2026-11-13'), MAIN_SLIP);
w('| Same dates (2024-08-16 → 2026-11-13) | Trades | Avg pts | Expectancy (1 pt) | PF | Net P&L |'); w('|---|---|---|---|---|---|');
w(`| Close-based | ${oA.n} | ${f(oA.avgPts)} | ${rs(oA.expectancy)} | ${f(oA.pf, 2)} | ${rs(oA.netTotal)} |`);
w(`| Sahi OHLC | ${oB.n} | ${f(oB.avgPts)} | ${rs(oB.expectancy)} | ${f(oB.pf, 2)} | ${rs(oB.netTotal)} |`);
w();
w('**Range widened by 4 points on each side (full re-run, same periods):**'); w();
w('| Period | Trades | Avg pts | Expectancy (1 pt) | PF | Net P&L | Max DD |'); w('|---|---|---|---|---|---|---|');
for (const [lbl, a, b] of [['Primary 2021-11-17 → 2024-12-25', '2021-11-17', '2024-12-25'], ['Secondary (ALREADY SEEN) 2024-12-26 → 2026-11-13', '2024-12-26', '2026-11-13']]) {
  const x = stats(pick('ORB60', 'wide4', a, b), MAIN_SLIP); w(`| ${lbl} | ${x.n} | ${f(x.avgPts)} | ${rs(x.expectancy)} | ${f(x.pf, 2)} | ${rs(x.netTotal)} | ${rs(x.maxDD)} |`);
}
w();

w('## ORB15 (Setup 3)'); w();
chartSvg('equity_orb15.svg', 'ORB15 primary (Sahi 1m OHLC) — cumulative net P&L, 1 lot', pick('ORB15', 'ohlc', '2024-08-16', '2026-11-13'), '2026-09-28');
periodSection(P[4], 'equity_orb15.svg');
periodSection(P[5]);
periodSection(P[6]);
w('### Side by side'); w();
w('| Period | Trades | Avg pts | Expectancy (1 pt) | PF | Net P&L | Max DD |'); w('|---|---|---|---|---|---|---|');
for (const id of ['orb15_primary', 'orb15_biased', 'orb15_seen']) { const p = P.find((x) => x.id === id)!; const x = stats(setsBy[id], MAIN_SLIP); w(`| ${p.label} | ${x.n} | ${f(x.avgPts)} | ${rs(x.expectancy)} | ${f(x.pf, 2)} | ${rs(x.netTotal)} | ${rs(x.maxDD)} |`); }
w();
const c15 = compareVariants('close', 'ohlc', 'ORB15');
w(`Close-based vs Sahi OHLC on the same ORB15 dates (2024-08-16 →): same-direction days with a different exit ${c15.exitChange} of ${c15.both}; total index-point change (OHLC − close) ${f(c15.totalPtsChange, 0)}. This is the size of the bias in the close-based secondary run.`);
w();

w('## Setups 1 and 4 — NOT TESTABLE'); w();
w('There is no aggressor buy/sell volume, no trade-tick data and no futures data for any date (order-flow level D only, and not even on futures). Per instruction, the PROXY was not run. See `ORDERFLOW_CAPTURE_PLAN.md` for collecting real data going forward.');
w();

w('## Reference check — 24 Dec 2026 (Sahi spot only; the options dataset ends 2026-11-13)'); w();
w(referenceCheck('2026-12-24'));
w();

w('## Costs and dated rules'); w();
w('All values with effective dates and source URLs are in `config/market_rules.json`. Summary:'); w();
w('| Item | Values by date | Status |'); w('|---|---|---|');
w(`| Lot size (by contract expiry) | ${rules.lotSize.rows.map((r: any) => `${r.fromExpiry}…${r.toExpiry}: ${r.lot}`).join('; ')} | NSE/FAOP/64625 and 70616 VERIFIED; the 50→25 change SECONDARY |`);
w('| Weekly expiry | Thursday to 2025-08-31, Tuesday from 2025-09-01; previous trading day if a holiday | VERIFIED (NSE/FAOP/68747) |');
w(`| STT, sell side, % of premium | ${rules.sttOptionSellPctOfPremium.rows.map((r: any) => `${r.from}: ${r.pct}`).join('; ')} | SECONDARY (exchange/tax circulars via search) |`);
w(`| NSE transaction charge, % of premium | ${rules.nseOptionTxnPctOfPremium.rows.map((r: any) => `${r.from}: ${r.pct}${r.alt ? ` (alt ${r.alt})` : ''}`).join('; ')} | to 2024-09-30 VERIFIED (NSE/FA/56129); 2024-10-01 SECONDARY; 2026-03-01 **UNVERIFIED** — results shown at both values |`);
w('| SEBI fee | ₹10 per crore, both sides | SECONDARY |');
w('| Stamp duty | 0.003 % buy side | SECONDARY (PIB) |');
w('| GST | 18 % on brokerage + exchange + SEBI | SECONDARY |');
w('| Brokerage | ₹20 per order | ASSUMPTION |');
w();
w('Trading calendar: Sahi NIFTY daily candles that traded (volume > 0 or high > low). Sahi also returns flat zero-volume candles on some holidays (2022–2024); those are not trading days. Expiry calendar vs data: the rule and the option-premium roll agree on every session except these (both are next to an excluded session, so the data test has no next-day straddle):');
w();
for (const c of raw.calendarCheck) w(`- ${c}`);
w();

w('## Excluded sessions'); w();
w('| Date | Reason |'); w('|---|---|');
for (const e of raw.excluded) w(`| ${e.date} | ${e.reason} |`);
w();
w('Weekday exchange holidays (no Sahi trading candle, no dataset session) are not listed.');
w();
w('## Variations log'); w();
w('| # | Setup | Variation | Period used | Chosen? | Outcome |'); w('|---|---|---|---|---|---|');
const vl = (id: string) => { const x = stats(setsBy[id], MAIN_SLIP); return `PF ${f(x.pf, 2)}, net ${rs(x.netTotal)}, ${x.n} trades`; };
w(`| 1 | ORB60 | rules as written (opposite-side stop, 15:15 exit) | primary | headline | ${vl('orb60_primary')} |`);
w(`| 2 | ORB60 | stop at middle of range | primary (+ seen) | no — reported separately by instruction | ${vl('orb60mid_primary')} |`);
w(`| 3 | ORB60 | range ±4 pts (robustness) | primary (+ seen) | no | see Robustness |`);
w(`| 4 | ORB60 | Sahi OHLC range/stops (robustness) | 2024-08-16 → | no | see Robustness |`);
w(`| 5 | ORB15 | rules as written on Sahi OHLC | primary | headline | ${vl('orb15_primary')} |`);
w(`| 6 | ORB15 | close-based (BIASED) | 2021-11-17 → 2024-08-15 | no | ${vl('orb15_biased')} |`);
w('| – | ORB60 | 14:45 exit | – | dropped by instruction | not run |');
w();
w('## Files'); w();
w('- `out/trades_orb60.csv` (headline rules, all periods), `out/trades_orb60_midstop.csv`, `out/trades_orb15.csv` (primary, BIASED and ALREADY SEEN periods labelled in the `period` column). The `cvd` column is NOT AVAILABLE for every row.');
w('- `out/equity_orb60.svg`, `out/equity_orb60_midstop.svg`, `out/equity_orb15.svg` — equity curve and drawdown.');
w('- `out/raw_trades.json` — every simulated trade (signal and mirror directions, all variants) before costs.');

fs.writeFileSync(path.join(ROOT, 'REPORT.md'), md);
const lab = (setup: string, variant: string, ps: Period[]) => ps.filter((p) => p.setup === setup && p.variant === variant).flatMap((p) => setsBy[p.id].map((t) => ({ period: p.label, t })));
writeCsv('trades_orb60.csv', lab('ORB60', 'base', P));
writeCsv('trades_orb60_midstop.csv', lab('ORB60', 'mid', P));
writeCsv('trades_orb15.csv', [...lab('ORB15', 'close', P), ...lab('ORB15', 'ohlc', P)].sort((a, b) => a.t.date.localeCompare(b.t.date)));
console.log('verdicts', { ORB60: v60.v, ORB15: v15.v });
for (const id of Object.keys(setsBy)) { const x = stats(setsBy[id], 1); console.log(id, x.n, 'avgPts', f(x.avgPts), 'exp', rs(x.expectancy), 'PF', f(x.pf, 2), 'net', rs(x.netTotal), 'w/o best5', rs(x.withoutBest5)); }
console.log(v60.checks, v15.checks);
