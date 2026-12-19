/*
 * Hedged expiry-day straddle grid (user: "hedge version idea kudu" → "mm", 2026-12-19).
 *   cd apps/server && npx tsx probes/option-selling-hedged.ts
 *
 * Same data and rules as probes/option-selling-study.ts variant B (read-only dataset, no Sahi calls, no orders, nothing
 * written to flow.sqlite; results in data/research-probes/option-selling-hedged-<run>/):
 *  - Expiry day ESTIMATED: next trading day's opening ATM straddle ≥ 1.8 × this day's last ATM straddle.
 *  - 09:20 decision: sell ATM CE + PE, buy one CE wing above and one PE wing below; every fill = next minute open
 *    ± 0.5 % against us; OPTIONS charges per order; 1 lot per leg at the scrip-master lot.
 *  - Short legs: stop when a minute closes ≥ entry × 1.30; otherwise bought back at 15:15.
 * Grid (fixed before the run):
 *  - wing: ±5, ±8, ±10 strikes, or CHEAP = the first strike from ±3 outwards whose 09:20 close ≤ ₹5 (none within ±10
 *    → ±10, counted as cheapFallback). The dataset holds ATM±10 only.
 *  - on a short-leg stop, the same-side wing is KEPT to 15:15 or SOLD at the same minute.
 * A day where any of the 4 legs has no bar right after 09:20 is skipped; "unhedgedSameDays" is the unhedged straddle on
 * exactly the days the hedged config traded, for a like-for-like comparison.
 */
import fs from 'node:fs';
import path from 'node:path';
import { SERVER_ROOT } from '../src/config.js';
import { sqliteDb } from '../src/db/database.js';
import { DatasetStore, type DatasetDay } from '../src/practice/dataset.js';
import { CHARGE_PRESETS, orderCharges } from '../src/backtest/charges.js';

const store = new DatasetStore();
const CH = CHARGE_PRESETS.OPTIONS;
const SLIP = Number(process.env.SLIP ?? 0.005);
const EXPIRY_RATIO = 1.8, SL = 0.3, CHEAP_MAX = 5;
const hhmm = (h: number, m: number) => h * 60 + m;
const SIG = hhmm(9, 20), END = hhmm(15, 15);

type Side = 'SELL' | 'BUY';
interface Trade { date: string; net: number; charges: number; credit: number; wingCost: number; wingSteps: number; cheapFallback: boolean; fallbacks: number; spotMoveSteps: number; detail: string }

function lotFor(symbol: string): number {
  const rows = sqliteDb.prepare("select lot_size, expiry_date from instruments where underlying_symbol = ? and instrument_type = 'OPTIDX' and lot_size > 0").all(symbol) as { lot_size: number; expiry_date: string }[];
  const key = (d: string) => d.split('-').reverse().join('-');
  rows.sort((a, b) => key(a.expiry_date).localeCompare(key(b.expiry_date)));
  if (!rows.length) throw new Error(`No ${symbol} options in the scrip master`);
  return rows[0].lot_size;
}
const stepOf = (d: DatasetDay) => {
  const s = [...new Set([...d.legs.keys()].map(k => Number(k.split('|')[0])))].sort((a, b) => a - b);
  let step = Infinity; for (let i = 1; i < s.length; i++) step = Math.min(step, s[i] - s[i - 1]);
  return step;
};
const spotAt = (d: DatasetDay, m: number) => { let v: number | null = null; for (const [t, s] of d.spot) { if (t > m) break; v = s; } return v; };
const atm = (spot: number, step: number) => Math.round(spot / step) * step;
const bars = (d: DatasetDay, strike: number, type: string) => d.legs.get(`${strike}|${type}`) ?? [];
const nextOpen = (d: DatasetDay, strike: number, type: string, m: number) => bars(d, strike, type).find(b => b[0] > m && b[0] <= m + 3)?.[1] ?? null;
const closeAt = (d: DatasetDay, strike: number, type: string, m: number) => { let v: number | null = null; for (const b of bars(d, strike, type)) { if (b[0] > m) break; v = b[2]; } return v; };
const intrinsic = (spot: number, strike: number, type: string) => Math.max(0, type === 'CE' ? spot - strike : strike - spot);
const fill = (px: number, side: Side) => side === 'SELL' ? px * (1 - SLIP) : px * (1 + SLIP);

function straddleValue(d: DatasetDay, m: number, step: number, last = false): number | null {
  const sp = last ? d.spot[d.spot.length - 1][1] : spotAt(d, m); if (sp == null) return null;
  const k = atm(sp, step);
  const pick = (t: string) => last ? (bars(d, k, t).at(-1)?.[2] ?? null) : closeAt(d, k, t, m);
  const c = pick('CE'), p = pick('PE');
  return c != null && p != null ? c + p : null;
}

async function* tradingDays(symbol: string): AsyncGenerator<DatasetDay> {
  const cov = store.coverage().find(c => c.symbol === symbol); if (!cov) return;
  const end = new Date(cov.to + 'T00:00:00Z'); end.setUTCDate(end.getUTCDate() + 4);
  for (let t = new Date(cov.from + 'T00:00:00Z'); t <= end; t.setUTCDate(t.getUTCDate() + 1)) {
    const wd = t.getUTCDay(); if (wd === 0 || wd === 6) continue;
    const day = await store.day(symbol, t.toISOString().slice(0, 10));
    if (day && day.spot.length > 300) yield day;
  }
}

/** Wing distance in strikes for a side; null = no usable strike. */
function wingSteps(d: DatasetDay, k: number, step: number, type: 'CE' | 'PE', mode: number | 'CHEAP'): { steps: number; fallback: boolean } {
  if (mode !== 'CHEAP') return { steps: mode, fallback: false };
  const dir = type === 'CE' ? 1 : -1;
  for (let n = 3; n <= 10; n++) { const c = closeAt(d, k + dir * n * step, type, SIG); if (c != null && c <= CHEAP_MAX) return { steps: n, fallback: false }; }
  return { steps: 10, fallback: true };
}

/** Exit price for a leg decided at minute m (next open, else intrinsic). */
function exitPx(d: DatasetDay, strike: number, type: string, m: number): { px: number; fb: boolean } {
  const px = nextOpen(d, strike, type, m); if (px != null) return { px, fb: false };
  return { px: intrinsic(spotAt(d, m)!, strike, type), fb: true };
}

/** mode null = unhedged. */
function trade(d: DatasetDay, step: number, lot: number, mode: number | 'CHEAP' | null, onStop: 'KEEP' | 'SELL'): Trade | null {
  const sp = spotAt(d, SIG); if (sp == null) return null;
  const k = atm(sp, step);
  let gross = 0, charges = 0, credit = 0, wingCost = 0, fallbacks = 0, wsteps = 0, cheapFallback = false; const notes: string[] = [];
  const book = (side: Side, px: number) => { charges += orderCharges(CH, side, Math.round(px * 100), lot); };
  // Entry: check every leg has a bar first, so a skipped day never half-enters.
  const plan: { type: 'CE' | 'PE'; short: number; wing: number | null }[] = [];
  for (const type of ['CE', 'PE'] as const) {
    let wing: number | null = null;
    if (mode != null) {
      const w = wingSteps(d, k, step, type, mode); wsteps = Math.max(wsteps, w.steps); cheapFallback ||= w.fallback;
      wing = k + (type === 'CE' ? 1 : -1) * w.steps * step;
      if (nextOpen(d, wing, type, SIG) == null) return null;
    }
    if (nextOpen(d, k, type, SIG) == null) return null;
    plan.push({ type, short: k, wing });
  }
  for (const { type, short, wing } of plan) {
    const e = fill(nextOpen(d, short, type, SIG)!, 'SELL'); credit += e; book('SELL', e);
    let we: number | null = null;
    if (wing != null) { we = fill(nextOpen(d, wing, type, SIG)!, 'BUY'); wingCost += we; book('BUY', we); }
    let stopM = END;
    for (const b of bars(d, short, type)) { if (b[0] <= SIG + 1) continue; if (b[0] >= END) break; if (b[2] >= e * (1 + SL)) { stopM = b[0]; break; } }
    const sx = exitPx(d, short, type, stopM); fallbacks += +sx.fb;
    const x = fill(sx.px, 'BUY'); gross += (e - x) * lot; book('BUY', x);
    if (stopM < END) notes.push(`${type} stop ${Math.floor(stopM / 60)}:${String(stopM % 60).padStart(2, '0')}`);
    if (wing != null && we != null) {
      const wm = onStop === 'SELL' ? stopM : END;
      const wx = exitPx(d, wing, type, wm); fallbacks += +wx.fb;
      const y = fill(wx.px, 'SELL'); gross += (y - we) * lot; book('SELL', y);
    }
  }
  return { date: d.date, net: gross - charges, charges, credit: credit * lot, wingCost: wingCost * lot, wingSteps: wsteps, cheapFallback, fallbacks,
    spotMoveSteps: (spotAt(d, END)! - sp) / step, detail: `ATM ${k}${mode != null ? ` wings ±${wsteps}` : ''}${notes.length ? ' · ' + notes.join(', ') : ''}` };
}

function metrics(ts: Trade[]) {
  const r = (x: number) => Math.round(x);
  const pf = (a: Trade[]) => { const w = a.filter(t => t.net > 0).reduce((s, t) => s + t.net, 0), l = -a.filter(t => t.net <= 0).reduce((s, t) => s + t.net, 0); return l ? +(w / l).toFixed(2) : null; };
  let eq = 0, peak = 0, dd = 0; for (const t of ts) { eq += t.net; peak = Math.max(peak, eq); dd = Math.max(dd, peak - eq); }
  const byYear: Record<string, string> = {};
  for (const y of [...new Set(ts.map(t => t.date.slice(0, 4)))]) { const yt = ts.filter(t => t.date.startsWith(y)); byYear[y] = `n ${yt.length} PF ${pf(yt)} net ${r(yt.reduce((s, t) => s + t.net, 0))}`; }
  const sorted = [...ts].sort((a, b) => a.net - b.net);
  const net = ts.reduce((s, t) => s + t.net, 0);
  return {
    trades: ts.length, winRate: `${(100 * ts.filter(t => t.net > 0).length / ts.length).toFixed(1)}%`, profitFactor: pf(ts), net: r(net),
    expectancy: r(net / ts.length), maxDrawdown: r(dd), worstDay: r(sorted[0]?.net ?? 0),
    avgCredit: r(ts.reduce((s, t) => s + t.credit, 0) / ts.length), avgWingCost: r(ts.reduce((s, t) => s + t.wingCost, 0) / ts.length),
    avgWingSteps: +(ts.reduce((s, t) => s + t.wingSteps, 0) / ts.length).toFixed(1), cheapFallbacks: ts.filter(t => t.cheapFallback).length,
    exitsAtIntrinsic: ts.reduce((s, t) => s + t.fallbacks, 0), byYear,
    worst3: sorted.slice(0, 3).map(t => `${t.date} ${r(t.net)} (${t.detail}, move ${t.spotMoveSteps.toFixed(1)} steps)`),
  };
}

const MODES: (number | 'CHEAP')[] = [5, 8, 10, 'CHEAP'];
const results: Record<string, unknown> = {};
const summary: string[] = [];
for (const symbol of ['NIFTY', 'SENSEX']) {
  const lot = lotFor(symbol);
  const sets: Record<string, Trade[]> = {}; const base: Record<string, Trade[]> = {}; const unhedged: Trade[] = [];
  let cur: DatasetDay | null = null, step = 0, expiries = 0;
  for await (const next of tradingDays(symbol)) {
    if (!step) step = stepOf(next);
    if (cur) {
      const last = straddleValue(cur, 0, step, true), nxt = straddleValue(next, hhmm(9, 16), step);
      if (last && nxt && nxt >= EXPIRY_RATIO * last) {
        expiries++;
        const u = trade(cur, step, lot, null, 'KEEP'); if (u) unhedged.push(u);
        for (const m of MODES) for (const s of ['KEEP', 'SELL'] as const) {
          const t = trade(cur, step, lot, m, s); const key = `wings_${m}_${s}`;
          if (t && u) { (sets[key] ??= []).push(t); (base[key] ??= []).push(u); }
        }
      }
    }
    cur = next;
  }
  const out: Record<string, unknown> = { lot, strikeStep: step, estimatedExpiryDays: expiries, unhedged: metrics(unhedged) };
  summary.push(`${symbol} unhedged: ${unhedged.length} tr PF ${(out.unhedged as any).profitFactor} net ${(out.unhedged as any).net} DD ${(out.unhedged as any).maxDrawdown} worst ${(out.unhedged as any).worstDay}`);
  for (const [k, v] of Object.entries(sets)) {
    const m = metrics(v), b = metrics(base[k]);
    out[k] = { ...m, unhedgedSameDays: { trades: b.trades, profitFactor: b.profitFactor, net: b.net, maxDrawdown: b.maxDrawdown, worstDay: b.worstDay } };
    summary.push(`${symbol} ${k}: ${m.trades} tr PF ${m.profitFactor} (unhedged same days ${b.profitFactor}) net ${m.net} exp ${m.expectancy} DD ${m.maxDrawdown} worst ${m.worstDay} wingCost ${m.avgWingCost} avg±${m.avgWingSteps} | ${Object.entries(m.byYear).map(([y, s]) => `${y}: ${s.split(' net')[0]}`).join(' · ')}`);
  }
  results[symbol] = out;
}

const outDir = path.join(SERVER_ROOT, 'data', 'research-probes', `option-selling-hedged-${new Date().toISOString().replace(/[:.]/g, '-')}`);
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify(results, null, 2));
console.log(summary.join('\n'));
console.log(`\nSaved: ${outDir}`);
