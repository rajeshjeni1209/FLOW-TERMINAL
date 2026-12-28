// Steps 2-3: one read-only pass over the raw dataset; writes out/raw_trades.json (no costs yet; report.ts applies them).
// Usage: npx tsx backtest_cvd_orb/src/run.ts <dataset data-v1 dir>
import fs from 'node:fs';
import path from 'node:path';
import { listTar, readJsonGz, istDate, istMinute, hhmm, type RollingFile } from './tar.js';
import { ROOT, lotSize, loadTradingDays, weeklyExpiry, weekday, loadVix } from './config.js';
import {
  type Bars, type Dir, range, firstCloseOutside, walkExit, atmStrike,
  ORB60_SIGNAL_ROWS, ORB15_SIGNAL_ROWS, R0915, R1014, R0929, R1514, R1515,
} from './rules.js';

const DIR = process.argv[2];
const ROWS = 930; // rows >= 15:30 are ignored
const tradingDays = loadTradingDays();
const vixBefore = loadVix();

// ---- Sahi 1m OHLC (points) by date
const sahi = new Map<string, Bars>();
{
  const j = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'sahi_nifty_1m.json'), 'utf8'));
  for (const [ms, o, h, l, c] of j.candles as number[][]) {
    const d = new Date(ms + 19800000).toISOString().slice(0, 10), m = istMinute(ms / 1000);
    if (m >= ROWS) continue;
    let b = sahi.get(d);
    if (!b) sahi.set(d, (b = { open: [], high: [], low: [], close: [] }));
    b.open![m] = o / 100; b.high![m] = h / 100; b.low![m] = l / 100; b.close[m] = c / 100;
  }
}

// ---- option access for one session
interface Leg { open: number[]; close: number[]; vol: number[] }
type Opt = Map<string, Leg>;
const key = (type: 'CE' | 'PE', k: number) => type + k;
function fillEntry(opt: Opt, type: 'CE' | 'PE', k: number, row: number) {
  const leg = opt.get(key(type, k));
  for (let r = row; r <= Math.min(row + 5, ROWS - 1); r++) if (leg && leg.vol[r] > 0 && leg.open[r] > 0) return { price: leg.open[r], row: r, delay: r - row };
  return null;
}
function fillExit(opt: Opt, type: 'CE' | 'PE', k: number, row: number, spotNow: number) {
  const leg = opt.get(key(type, k));
  const intrinsic = () => ({ price: Math.max(0, type === 'CE' ? spotNow - k : k - spotNow), row, delay: 0, flag: 'INTRINSIC' as const });
  if (!leg || leg.open[row] == null) return intrinsic(); // strike outside the ATM+-10 window at the exit row
  for (let r = row; r <= Math.min(row + 5, ROWS - 1); r++) if (leg.vol[r] > 0 && leg.open[r] > 0) return { price: leg.open[r], row: r, delay: r - row, flag: '' as const };
  for (let r = row; r >= 0; r--) if (leg.vol[r] > 0 && leg.close[r] > 0) return { price: leg.close[r], row, delay: 0, flag: 'LTP' as const };
  return intrinsic();
}

export interface RawTrade {
  setup: 'ORB60' | 'ORB15'; variant: string; side: 'SIGNAL' | 'MIRROR'; date: string; weekday: string; dir: Dir;
  signalRow: string; rangeHi: number; rangeLo: number; spotEntry: number; stop: number; target: number | null;
  reason: string; spotExitRow: string; spotExit: number; gap: boolean; points: number;
  type: 'CE' | 'PE'; strike: number; expiry: string; isExpiry: boolean; lot: number; symbol: string;
  entryRow: string; entryDelay: number; optEntry: number; exitRow: string; exitDelay: number; optExit: number; exitFlag: string;
  vix: number | null;
}
const trades: RawTrade[] = [];
const skipped: { setup: string; variant: string; date: string; side: string; why: string }[] = [];

function simulate(setup: RawTrade['setup'], variant: string, date: string, bars: Bars, opt: Opt, useOhlc: boolean,
  sig: { dir: Dir; row: number }, hi: number, lo: number, stopFor: (dir: Dir, entry: number) => number, targetFor: (dir: Dir, entry: number) => number | null) {
  const expiry = weeklyExpiry(date, tradingDays);
  for (const side of ['SIGNAL', 'MIRROR'] as const) {
    const dir: Dir = side === 'SIGNAL' ? sig.dir : sig.dir === 'LONG' ? 'SHORT' : 'LONG';
    const spotEntry = bars.close[sig.row]!;
    const strike = atmStrike(spotEntry), type = dir === 'LONG' ? 'CE' : 'PE';
    const ent = fillEntry(opt, type, strike, sig.row + 1);
    if (!ent) { skipped.push({ setup, variant, date, side, why: `no traded ${type} ${strike} row within 5 min of ${hhmm(sig.row + 1)}` }); continue; }
    const stop = stopFor(dir, spotEntry), target = targetFor(dir, spotEntry);
    const ex = walkExit(bars, dir, ent.row, R1514, stop, target, useOhlc);
    const exitRow = ex.reason === 'TIME' ? R1515 : ex.row + 1;
    const spotNow = bars.close[exitRow - 1] ?? ex.spotExit;
    const out = fillExit(opt, type, strike, exitRow, spotNow);
    const s = dir === 'LONG' ? 1 : -1;
    trades.push({
      setup, variant, side, date, weekday: weekday(date), dir, signalRow: hhmm(sig.row), rangeHi: hi, rangeLo: lo, spotEntry, stop, target,
      reason: ex.reason, spotExitRow: hhmm(ex.row), spotExit: ex.spotExit, gap: ex.gap, points: +(s * (ex.spotExit - spotEntry)).toFixed(2),
      type, strike, expiry, isExpiry: expiry === date, lot: lotSize(expiry), symbol: `NIFTY ${expiry} ${strike} ${type}`,
      entryRow: hhmm(ent.row), entryDelay: ent.delay, optEntry: ent.price, exitRow: hhmm(out.row), exitDelay: out.delay, optExit: out.price, exitFlag: out.flag,
      vix: vixBefore(date),
    });
  }
}

function orb60(variant: string, date: string, bars: Bars, opt: Opt, useOhlc: boolean, widen: number, mid: boolean) {
  const r = range(bars, R0915, R1014, useOhlc);
  if (!r) return skipped.push({ setup: 'ORB60', variant, date, side: '-', why: 'first-hour rows missing' });
  const hi = r.hi + widen, lo = r.lo - widen;
  const sig = firstCloseOutside(bars, ORB60_SIGNAL_ROWS, hi, lo);
  if (!sig) return;
  // Stop = opposite side of the range (or its middle) for the signal direction; the mirror trade uses the same distance.
  const sigStop = mid ? (hi + lo) / 2 : sig.dir === 'LONG' ? lo : hi;
  const dist = Math.abs(bars.close[sig.row]! - sigStop);
  simulate('ORB60', variant, date, bars, opt, useOhlc, sig, hi, lo, (dir, e) => (dir === 'LONG' ? e - dist : e + dist), () => null);
}
function orb15(variant: string, date: string, bars: Bars, opt: Opt, useOhlc: boolean) {
  const r = range(bars, R0915, R0929, useOhlc);
  if (!r) return skipped.push({ setup: 'ORB15', variant, date, side: '-', why: 'opening-range rows missing' });
  const sig = firstCloseOutside(bars, ORB15_SIGNAL_ROWS, r.hi, r.lo);
  if (!sig) return;
  simulate('ORB15', variant, date, bars, opt, useOhlc, sig, r.hi, r.lo, (dir, e) => (dir === 'LONG' ? e - 31 : e + 31), (dir, e) => (dir === 'LONG' ? e + 62 : e - 62));
}

// ---- session pass
const excluded: { date: string; reason: string }[] = [];
const seen = new Set<string>();
const sessionDates: string[] = [];
const inferred: { date: string; rollRatio: number | null; tv: number | null }[] = [];
const prevStraddle: { date: string; s1525: number | null; spot: number | null }[] = [];
for (const tar of fs.readdirSync(DIR).filter((f) => /^dhan_rolling_20\d\d\.tar$/.test(f)).sort()) {
  const file = path.join(DIR, tar);
  for (const e of listTar(file)) {
    if (!/^rolling\/NIFTY_\d{4}-\d{2}-\d{2}\.json\.gz$/.test(e.name)) continue;
    const j = readJsonGz<RollingFile>(file, e);
    const atm = j.series.ATM_CALL;
    if (!atm?.timestamp.length) continue;
    const errorsInFile = Object.keys(j.errors ?? {}).length;
    const dates = [...new Set(atm.timestamp.map(istDate))];
    for (const date of dates) {
      if (seen.has(date)) continue; // duplicate copies were checked identical
      seen.add(date);
      const spot: Bars = { close: [] };
      const opt: Opt = new Map();
      for (const [name, s] of Object.entries(j.series)) {
        const type = name.endsWith('_CALL') ? 'CE' : 'PE';
        s.timestamp.forEach((t, i) => {
          if (istDate(t) !== date) return;
          const m = istMinute(t);
          if (m >= ROWS || m < R0915) return;
          if (name === 'ATM_CALL' && s.spot[i] != null && s.spot[i]! > 0) spot.close[m] = s.spot[i]!;
          const k = key(type, s.strike[i]);
          let leg = opt.get(k);
          if (!leg) opt.set(k, (leg = { open: [], close: [], vol: [] }));
          if (leg.open[m] == null) { leg.open[m] = s.open[i]; leg.close[m] = s.close[i]; leg.vol[m] = s.volume[i]; }
        });
      }
      // ATM straddle at 15:25 for the expiry cross-check
      const k1525 = spot.close[925] != null ? atmStrike(spot.close[925]!) : null;
      const s1525 = k1525 != null ? (opt.get(key('CE', k1525))?.close[925] ?? NaN) + (opt.get(key('PE', k1525))?.close[925] ?? NaN) : null;
      const k0920 = spot.close[560] != null ? atmStrike(spot.close[560]!) : null;
      const s0920 = k0920 != null ? (opt.get(key('CE', k0920))?.close[560] ?? NaN) + (opt.get(key('PE', k0920))?.close[560] ?? NaN) : null;
      const prev = prevStraddle.at(-1);
      if (prev) inferred.push({ date: prev.date, rollRatio: prev.s1525 && s0920 ? +(s0920 / prev.s1525).toFixed(2) : null, tv: prev.s1525 && prev.spot ? +((prev.s1525 / prev.spot) * 100).toFixed(3) : null });
      prevStraddle.push({ date, s1525, spot: spot.close[925] ?? null });

      // exclusions
      const wd = weekday(date);
      const missing: string[] = [];
      for (let m = R0915; m <= 929; m++) if (spot.close[m] == null) missing.push(hhmm(m));
      let reason = '';
      if (wd === 'Sat' || wd === 'Sun') reason = `SPECIAL: weekend session (${wd})`;
      else if (missing.length > 30) reason = `SPECIAL: short/odd session (${375 - missing.length} regular rows)`;
      else if (errorsInFile > 0) reason = `INCOMPLETE: source file has ${errorsInFile} download errors (missing series)`;
      else if (missing.length > 0) reason = `INCOMPLETE: ${missing.length} spot rows missing (${missing.slice(0, 4).join(', ')})`;
      else if (!tradingDays.has(date)) reason = 'NOT A SAHI TRADING DAY';
      if (reason) { excluded.push({ date, reason }); continue; }
      sessionDates.push(date);

      orb60('base', date, spot, opt, false, 0, false);
      orb60('mid', date, spot, opt, false, 0, true);
      orb60('wide4', date, spot, opt, false, 4, false);
      orb15('close', date, spot, opt, false);
      const sb = sahi.get(date);
      if (sb) {
        let full = true;
        for (let m = R0915; m <= 929; m++) if (sb.close[m] == null) { full = false; break; }
        if (full) { orb60('ohlc', date, sb, opt, true, 0, false); orb15('ohlc', date, sb, opt, true); }
        else skipped.push({ setup: '*', variant: 'ohlc', date, side: '-', why: 'Sahi 1m rows missing' });
      }
    }
  }
}
// Sahi trading days inside the dataset span with no dataset session = missing data
const first = sessionDates[0], last = '2026-11-13';
for (const d of [...tradingDays].sort()) if (d >= first && d <= last && !seen.has(d)) excluded.push({ date: d, reason: 'MISSING DATA: exchange trading day (Sahi daily candle exists) but no dataset session' });
excluded.sort((a, b) => a.date.localeCompare(b.date));

// expiry calendar vs data inference
const calendarCheck: string[] = [];
for (const x of inferred) {
  const dataSaysExpiry = x.rollRatio != null && x.rollRatio > 1.6 && (x.tv ?? 1) < 0.5;
  const ruleSaysExpiry = weeklyExpiry(x.date, tradingDays) === x.date;
  if (dataSaysExpiry !== ruleSaysExpiry) calendarCheck.push(`${x.date} ${weekday(x.date)}: rule=${ruleSaysExpiry ? 'expiry' : 'no'} data=${dataSaysExpiry ? 'expiry' : 'no'} (ratio ${x.rollRatio}, tv ${x.tv} %)`);
}

fs.mkdirSync(path.join(ROOT, 'out'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'out', 'raw_trades.json'), JSON.stringify({ generatedAt: new Date().toISOString(), sessions: sessionDates.length, firstSession: first, lastSession: sessionDates.at(-1), excluded, skipped, calendarCheck, trades }));
console.log({ sessions: sessionDates.length, excluded: excluded.length, skipped: skipped.length, calendarDisagreements: calendarCheck.length, trades: trades.length });
const c: Record<string, number> = {}; for (const t of trades) if (t.side === 'SIGNAL') c[`${t.setup}/${t.variant}`] = (c[`${t.setup}/${t.variant}`] ?? 0) + 1; console.log(c);
console.log(calendarCheck.join('\n'));
