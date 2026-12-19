/*
 * Option SELLING study (re-run of the 2026-12-18 study, whose script stayed on the old laptop).
 *   cd apps/server && npx tsx probes/option-selling-study.ts
 *
 * Data: the validated third-party 1-minute NIFTY/SENSEX options dataset (DatasetStore, read-only; minute open/close
 * only, ATM±10 strikes of the nearest weekly expiry). Research only: no Sahi calls, no orders, nothing written to
 * flow.sqlite. Results go to data/research-probes/option-selling-<run>/ (gitignored).
 *
 * Rules (fixed before the run, same as 2026-12-18):
 *  - Expiry day (ESTIMATED): day D is an expiry day if the next trading day's opening ATM straddle is ≥ 1.8 × D's
 *    last ATM straddle (the nearest-weekly series rolls to a longer-dated contract).
 *  - Fills: decision at a minute → fill at the NEXT minute's open, ± 0.5 % against us (sell × 0.995, buy × 1.005).
 *    If that leg has no bar in the 3 minutes after, the trade is skipped (entry) or valued at intrinsic (exit, counted).
 *  - Size: 1 lot per leg at the current nearest-expiry lot from the scrip master. Charges: OPTIONS preset per order.
 *  A) Overnight hedged strangle into expiry: at 15:10 on the trading day before D sell ATM±3 (CE above / PE below),
 *     buy ATM±7 wings; exit on D at 10:00 or 15:15.
 *  B) Expiry-day short straddle: on D sell ATM CE + PE at 09:20; per-leg stop when a minute closes ≥ entry × (1+SL);
 *     otherwise exit 15:15.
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
const EXPIRY_RATIO = 1.8;
const hhmm = (h: number, m: number) => h * 60 + m;

type Leg = { strike: number; type: 'CE' | 'PE'; side: 'SELL' | 'BUY' };
interface Trade { symbol: string; date: string; entryDate: string; net: number; gross: number; charges: number; credit: number; maxLoss?: number; spotMoveSteps: number; fallbacks: number; detail: string }

function lotFor(symbol: string): number {
  const rows = sqliteDb.prepare("select lot_size, expiry_date from instruments where underlying_symbol = ? and instrument_type = 'OPTIDX' and lot_size > 0").all(symbol) as { lot_size: number; expiry_date: string }[];
  const key = (d: string) => d.split('-').reverse().join('-');   // DD-MM-YYYY → YYYY-MM-DD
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
/** Open of the first bar in (m, m+3]. */
const nextOpen = (d: DatasetDay, strike: number, type: string, m: number) => bars(d, strike, type).find(b => b[0] > m && b[0] <= m + 3)?.[1] ?? null;
const closeAt = (d: DatasetDay, strike: number, type: string, m: number) => { let v: number | null = null; for (const b of bars(d, strike, type)) { if (b[0] > m) break; v = b[2]; } return v; };
const intrinsic = (spot: number, strike: number, type: string) => Math.max(0, type === 'CE' ? spot - strike : strike - spot);
const fill = (px: number, side: 'SELL' | 'BUY') => side === 'SELL' ? px * (1 - SLIP) : px * (1 + SLIP);
const opp = (s: 'SELL' | 'BUY') => (s === 'SELL' ? 'BUY' : 'SELL');

function straddle(d: DatasetDay, m: number, step: number, last = false): number | null {
  const sp = last ? d.spot[d.spot.length - 1][1] : spotAt(d, m); if (sp == null) return null;
  const k = atm(sp, step);
  const pick = (t: string) => last ? (bars(d, k, t).at(-1)?.[2] ?? null) : closeAt(d, k, t, m);
  const c = pick('CE'), p = pick('PE');
  return c != null && p != null ? c + p : null;
}

/** Streams trading days one at a time (holding every day at once runs out of memory). */
async function* tradingDays(symbol: string): AsyncGenerator<DatasetDay> {
  const cov = store.coverage().find(c => c.symbol === symbol); if (!cov) return;
  const end = new Date(cov.to + 'T00:00:00Z'); end.setUTCDate(end.getUTCDate() + 4);
  for (let t = new Date(cov.from + 'T00:00:00Z'); t <= end; t.setUTCDate(t.getUTCDate() + 1)) {
    const wd = t.getUTCDay(); if (wd === 0 || wd === 6) continue;
    const day = await store.day(symbol, t.toISOString().slice(0, 10));
    if (day && day.spot.length > 300) yield day;
  }
}

/** Exit a set of open legs on day d at decision minute m (fill next open; missing bar → intrinsic at m). */
function exitLegs(d: DatasetDay, legs: (Leg & { entry: number })[], m: number, lot: number) {
  let gross = 0, charges = 0, fallbacks = 0; const sp = spotAt(d, m)!;
  for (const l of legs) {
    let px = nextOpen(d, l.strike, l.type, m);
    if (px == null) { px = intrinsic(sp, l.strike, l.type); fallbacks++; }
    const x = fill(px, opp(l.side));
    gross += (l.side === 'SELL' ? l.entry - x : x - l.entry) * lot;
    charges += orderCharges(CH, opp(l.side), Math.round(x * 100), lot);
  }
  return { gross, charges, fallbacks };
}

function strangle(prev: DatasetDay, exp: DatasetDay, step: number, lot: number, exitM: number, inner = 3, wing = 7): Trade | null {
  const sig = hhmm(15, 10); const sp = spotAt(prev, sig); if (sp == null) return null;
  const k = atm(sp, step);
  const legs: Leg[] = [
    { strike: k + inner * step, type: 'CE', side: 'SELL' }, { strike: k - inner * step, type: 'PE', side: 'SELL' },
    { strike: k + wing * step, type: 'CE', side: 'BUY' }, { strike: k - wing * step, type: 'PE', side: 'BUY' }];
  const open: (Leg & { entry: number })[] = []; let charges = 0, credit = 0;
  for (const l of legs) {
    const px = nextOpen(prev, l.strike, l.type, sig); if (px == null) return null;
    const e = fill(px, l.side); open.push({ ...l, entry: e });
    credit += (l.side === 'SELL' ? e : -e); charges += orderCharges(CH, l.side, Math.round(e * 100), lot);
  }
  const x = exitLegs(exp, open, exitM, lot);
  const spExit = spotAt(exp, exitM)!;
  const gross = x.gross, ch = charges + x.charges;
  return { symbol: exp.symbol, date: exp.date, entryDate: prev.date, gross, charges: ch, net: gross - ch, credit: credit * lot,
    maxLoss: ((wing - inner) * step - credit) * lot, spotMoveSteps: (spExit - sp) / step, fallbacks: x.fallbacks,
    detail: `ATM ${k} spot ${sp.toFixed(0)}→${spExit.toFixed(0)}` };
}

function expiryStraddle(d: DatasetDay, step: number, lot: number, sl: number): Trade | null {
  const sig = hhmm(9, 20), end = hhmm(15, 15); const sp = spotAt(d, sig); if (sp == null) return null;
  const k = atm(sp, step); let gross = 0, charges = 0, credit = 0, fallbacks = 0; const notes: string[] = [];
  for (const type of ['CE', 'PE'] as const) {
    const px = nextOpen(d, k, type, sig); if (px == null) return null;
    const e = fill(px, 'SELL'); credit += e; charges += orderCharges(CH, 'SELL', Math.round(e * 100), lot);
    let exitM = end;
    for (const b of bars(d, k, type)) { if (b[0] <= sig + 1) continue; if (b[0] >= end) break; if (b[2] >= e * (1 + sl)) { exitM = b[0]; break; } }
    let xp = nextOpen(d, k, type, exitM); if (xp == null) { xp = intrinsic(spotAt(d, exitM)!, k, type); fallbacks++; }
    const x = fill(xp, 'BUY'); gross += (e - x) * lot; charges += orderCharges(CH, 'BUY', Math.round(x * 100), lot);
    if (exitM < end) notes.push(`${type} stop ${Math.floor(exitM / 60)}:${String(exitM % 60).padStart(2, '0')}`);
  }
  const spExit = spotAt(d, end)!;
  return { symbol: d.symbol, date: d.date, entryDate: d.date, gross, charges, net: gross - charges, credit: credit * lot,
    spotMoveSteps: (spExit - sp) / step, fallbacks, detail: `ATM ${k}${notes.length ? ' · ' + notes.join(', ') : ''}` };
}

function metrics(ts: Trade[]) {
  const r = (x: number) => Math.round(x);
  const wins = ts.filter(t => t.net > 0), losses = ts.filter(t => t.net <= 0);
  const gw = wins.reduce((s, t) => s + t.net, 0), gl = -losses.reduce((s, t) => s + t.net, 0);
  let eq = 0, peak = 0, dd = 0, streak = 0, maxStreak = 0;
  for (const t of ts) { eq += t.net; peak = Math.max(peak, eq); dd = Math.max(dd, peak - eq); streak = t.net <= 0 ? streak + 1 : 0; maxStreak = Math.max(maxStreak, streak); }
  const byYear: Record<string, { n: number; win: string; pf: number | null; net: number }> = {};
  for (const y of [...new Set(ts.map(t => t.date.slice(0, 4)))]) {
    const yt = ts.filter(t => t.date.startsWith(y)); const w = yt.filter(t => t.net > 0).reduce((s, t) => s + t.net, 0), l = -yt.filter(t => t.net <= 0).reduce((s, t) => s + t.net, 0);
    byYear[y] = { n: yt.length, win: `${Math.round(100 * yt.filter(t => t.net > 0).length / yt.length)}%`, pf: l ? +(w / l).toFixed(2) : null, net: r(w - l) };
  }
  const months = new Map<string, number>(); for (const t of ts) months.set(t.date.slice(0, 7), (months.get(t.date.slice(0, 7)) ?? 0) + t.net);
  const buckets: Record<string, { n: number; avg: number; win: string }> = {};
  for (const [name, lo, hi] of [['< 1 step', 0, 1], ['1–2', 1, 2], ['2–3', 2, 3], ['3–5', 3, 5], ['5–7', 5, 7], ['≥ 7', 7, 1e9]] as const) {
    const b = ts.filter(t => Math.abs(t.spotMoveSteps) >= lo && Math.abs(t.spotMoveSteps) < hi);
    if (b.length) buckets[name] = { n: b.length, avg: r(b.reduce((s, t) => s + t.net, 0) / b.length), win: `${Math.round(100 * b.filter(t => t.net > 0).length / b.length)}%` };
  }
  const sorted = [...ts].sort((a, b) => a.net - b.net);
  const fmt = (t: Trade) => `${t.date} ${r(t.net)} (${t.detail}, move ${t.spotMoveSteps.toFixed(1)} steps)`;
  return {
    trades: ts.length, winRate: `${(100 * wins.length / ts.length).toFixed(1)}%`, profitFactor: gl ? +(gw / gl).toFixed(2) : null,
    net: r(gw - gl), avgWin: r(gw / (wins.length || 1)), avgLoss: r(-gl / (losses.length || 1)), expectancy: r((gw - gl) / ts.length),
    charges: r(ts.reduce((s, t) => s + t.charges, 0)), avgCredit: r(ts.reduce((s, t) => s + t.credit, 0) / ts.length),
    maxLossPerTradeAvg: ts[0]?.maxLoss != null ? r(ts.reduce((s, t) => s + (t.maxLoss ?? 0), 0) / ts.length) : undefined,
    maxDrawdown: r(dd), maxLosingStreak: maxStreak, months: months.size, losingMonths: [...months.values()].filter(v => v < 0).length,
    worstMonth: [...months].sort((a, b) => a[1] - b[1])[0]?.map((v, i) => i ? r(v as number) : v),
    exitsAtIntrinsic: ts.reduce((s, t) => s + t.fallbacks, 0),
    byYear, bySpotMove: buckets, worst5: sorted.slice(0, 5).map(fmt), best3: sorted.slice(-3).reverse().map(fmt),
  };
}

const results: Record<string, unknown> = {};
const allTrades: Trade[] = [];
for (const symbol of ['NIFTY', 'SENSEX']) {
  const lot = lotFor(symbol);
  const sets: Record<string, Trade[]> = {};
  const add = (k: string, t: Trade | null) => { if (t) (sets[k] ??= []).push(t); };
  // Sliding window: prev (entry day for A), cur (candidate expiry), and the next day decides whether cur was an expiry.
  let prev: DatasetDay | null = null, cur: DatasetDay | null = null, prevWasExpiry = false;
  let step = 0, n = 0, expiries = 0, first = '', lastDate = '';
  for await (const next of tradingDays(symbol)) {
    n++; if (!first) { first = next.date; step = stepOf(next); } lastDate = next.date;
    if (cur) {
      const last = straddle(cur, 0, step, true), nextOpenStr = straddle(next, hhmm(9, 16), step);
      const isExpiry = !!(last && nextOpenStr && nextOpenStr >= EXPIRY_RATIO * last);
      if (isExpiry) {
        expiries++;
        if (prev && !prevWasExpiry) {
          add('A_strangle_exit_1515', strangle(prev, cur, step, lot, hhmm(15, 15)));
          add('A_strangle_exit_1000', strangle(prev, cur, step, lot, hhmm(10, 0)));
        }
        add('B_expiry_straddle_SL30', expiryStraddle(cur, step, lot, 0.3));
        add('B_expiry_straddle_SL50', expiryStraddle(cur, step, lot, 0.5));
      }
      prevWasExpiry = isExpiry;
    }
    prev = cur; cur = next;
  }
  allTrades.push(...(sets.A_strangle_exit_1515 ?? []));
  results[symbol] = { lot, strikeStep: step, tradingDays: n, from: first, to: lastDate, estimatedExpiryDays: expiries,
    ...Object.fromEntries(Object.entries(sets).map(([k, v]) => [k, metrics(v)])) };
}

const outDir = path.join(SERVER_ROOT, 'data', 'research-probes', `option-selling-${new Date().toISOString().replace(/[:.]/g, '-')}`);
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify(results, null, 2));
fs.writeFileSync(path.join(outDir, 'strangle-trades.csv'), ['symbol,entryDate,expiryDate,credit,maxLoss,gross,charges,net,spotMoveSteps,detail',
  ...allTrades.map(t => [t.symbol, t.entryDate, t.date, t.credit.toFixed(0), t.maxLoss?.toFixed(0), t.gross.toFixed(0), t.charges.toFixed(0), t.net.toFixed(0), t.spotMoveSteps.toFixed(2), `"${t.detail}"`].join(','))].join('\n'));
console.log(JSON.stringify(results, null, 2));
console.log(`\nSaved: ${outDir}`);
