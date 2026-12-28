// Step 1: inspect the raw NIFTY data (read-only) and write out/inspection.json for DATA_REPORT.md.
// Usage: npx tsx backtest_cvd_orb/src/inspect.ts <dataset data-v1 dir> [sahi5m.json for the open/close-label check]
import fs from 'node:fs';
import path from 'node:path';
import { listTar, readJsonGz, istDate, istMinute, hhmm, type RollingFile, type RollingSeries } from './tar.js';

const DIR = process.argv[2];
const SAHI = process.argv[3];
const OUT = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', 'out');
fs.mkdirSync(OUT, { recursive: true });

const OPEN = 555, LAST = 929; // 09:15 .. 15:29 candle labels
interface Day {
  date: string; weekday: string; file: string; labels: number; firstLabel: string; lastLabel: string;
  missingInSession: number; missingList: string[]; outOfSession: number; has1530: boolean; duplicateLabels: number;
  spotValid: number; spotBad: number; spotMaxJumpPct: number; seriesWithData: number; strikeStep: number | null;
  badOhlc: number; nonPositive: number; zeroVolume: number; oiMissing: number; ivMissing: number; legMinutes: number;
  atmOffSpot: number; straddle0920: number | null; straddle1525: number | null; spotOpen: number | null; spotClose: number | null;
  contractGap: number | null; fileErrors: number;
}
const days = new Map<string, Day>();
const dupDates: string[] = [];
const spotByDate = new Map<string, Map<number, number>>();
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const tars = fs.readdirSync(DIR).filter((f) => /^dhan_rolling_20\d\d\.tar$/.test(f)).sort();
let files = 0, emptyFiles = 0;
for (const tar of tars) {
  const file = path.join(DIR, tar);
  for (const e of listTar(file)) {
    const m = /^rolling\/NIFTY_(\d{4}-\d{2}-\d{2})\.json\.gz$/.exec(e.name);
    if (!m) continue;
    files++;
    const j = readJsonGz<RollingFile>(file, e);
    const atmC = j.series.ATM_CALL, atmP = j.series.ATM_PUT;
    if (!atmC || atmC.timestamp.length === 0) { emptyFiles++; continue; }
    const byDate = new Map<string, number[]>();
    atmC.timestamp.forEach((t, i) => { const d = istDate(t); (byDate.get(d) ?? byDate.set(d, []).get(d)!).push(i); });
    for (const [date, idx] of byDate) {
      if (days.has(date)) { dupDates.push(date); continue; }
      const labelsArr = idx.map((i) => istMinute(atmC.timestamp[i]));
      const uniq = new Set(labelsArr);
      const inSession = [...uniq].filter((x) => x >= OPEN && x <= LAST);
      const missing: string[] = [];
      for (let x = OPEN; x <= LAST; x++) if (!uniq.has(x)) missing.push(hhmm(x));
      let spotValid = 0, spotBad = 0, maxJump = 0, prev: number | null = null;
      const sm = new Map<number, number>();
      for (const i of idx) {
        const v = atmC.spot[i]; const mm = istMinute(atmC.timestamp[i]);
        if (v != null && v > 0) { spotValid++; if (prev) maxJump = Math.max(maxJump, Math.abs(v / prev - 1) * 100); prev = v; if (!sm.has(mm)) sm.set(mm, v); } else spotBad++;
      }
      spotByDate.set(date, sm);
      let badOhlc = 0, nonPos = 0, zeroVol = 0, oiMiss = 0, ivMiss = 0, legMin = 0, withData = 0;
      for (const s of Object.values(j.series) as RollingSeries[]) {
        if (s.timestamp.length) withData++;
        for (const i of idx) {
          if (i >= s.timestamp.length) continue;
          legMin++;
          const o = s.open[i], h = s.high[i], l = s.low[i], c = s.close[i];
          if (!(o > 0 && h > 0 && l > 0 && c > 0)) nonPos++;
          else if (h < Math.max(o, c) || l > Math.min(o, c) || h < l) badOhlc++;
          if (!(s.volume[i] > 0)) zeroVol++;
          if (!(s.oi[i] != null && (s.oi[i] as number) > 0)) oiMiss++;
          if (!(s.iv[i] != null && (s.iv[i] as number) > 0)) ivMiss++;
        }
      }
      const at = (mm: number) => idx.find((i) => istMinute(atmC.timestamp[i]) === mm);
      const i0920 = at(560), i1525 = at(925), i1015 = at(615);
      const strad = (i: number | undefined) => (i == null ? null : +(atmC.close[i] + (atmP?.close[i] ?? NaN)).toFixed(2));
      const p1 = j.series['ATM+1_CALL'];
      const steps = idx.map((i) => (p1?.strike[i] ?? NaN) - atmC.strike[i]).filter((x) => x > 0);
      const step = steps.length ? mode(steps) : null;
      let atmOff = 0;
      if (step) for (const i of idx) { const sp = atmC.spot[i]; if (sp && Math.abs(sp - atmC.strike[i]) > step / 2 + 0.01) atmOff++; }
      // Same-contract continuity: the 10:15 ATM call strike, looked up in any CALL series each minute 10:15..15:15
      let gap: number | null = null;
      if (i1015 != null) {
        const k = atmC.strike[i1015]; gap = 0;
        const calls = Object.entries(j.series).filter(([n]) => n.endsWith('_CALL')).map(([, s]) => s);
        for (const i of idx) { const mm = istMinute(atmC.timestamp[i]); if (mm < 615 || mm > 915) continue; if (!calls.some((s) => s.strike[i] === k && s.close[i] > 0)) gap++; }
      }
      const first = Math.min(...labelsArr), last = Math.max(...labelsArr);
      days.set(date, {
        date, weekday: WD[new Date(date + 'T00:00:00Z').getUTCDay()], file: `${tar}:${e.name}`, labels: uniq.size,
        firstLabel: hhmm(first), lastLabel: hhmm(last), missingInSession: missing.length, missingList: missing.slice(0, 12),
        outOfSession: [...uniq].filter((x) => x < OPEN || x > 930).length, has1530: uniq.has(930), duplicateLabels: labelsArr.length - uniq.size,
        spotValid, spotBad, spotMaxJumpPct: +maxJump.toFixed(3), seriesWithData: withData, strikeStep: step,
        badOhlc, nonPositive: nonPos, zeroVolume: zeroVol, oiMissing: oiMiss, ivMissing: ivMiss, legMinutes: legMin, atmOffSpot: atmOff,
        straddle0920: strad(i0920), straddle1525: strad(i1525), spotOpen: sm.get(OPEN) ?? null, spotClose: sm.get(LAST) ?? null,
        contractGap: gap, fileErrors: Object.keys(j.errors ?? {}).length, inSession: inSession.length,
      } as Day);
    }
  }
}
function mode(a: number[]) { const c = new Map<number, number>(); for (const x of a) c.set(x, (c.get(x) ?? 0) + 1); return [...c].sort((x, y) => y[1] - x[1])[0][0]; }

const list = [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
// Expiry inference: next session's 09:20 ATM straddle is much richer than this session's 15:25 straddle -> this session was an expiry day.
for (let i = 0; i < list.length - 1; i++) {
  const a = list[i], b = list[i + 1];
  (a as any).rollRatio = a.straddle1525 && b.straddle0920 ? +(b.straddle0920 / a.straddle1525).toFixed(2) : null;
  (a as any).tvPct1525 = a.straddle1525 && a.spotClose ? +((a.straddle1525 / a.spotClose) * 100).toFixed(3) : null;
}

// Weekdays with no data (holiday or missing, to be checked against the exchange holiday list)
const noData: string[] = [];
for (let t = Date.parse(list[0].date); t <= Date.parse(list.at(-1)!.date); t += 86400000) {
  const d = new Date(t).toISOString().slice(0, 10); const wd = new Date(t).getUTCDay();
  if (wd > 0 && wd < 6 && !days.has(d)) noData.push(d);
}

// Label check against Sahi 5m candles (Sahi labels are candle OPEN times, prices in paise)
let labelCheck: Record<string, unknown> | null = null;
if (SAHI && fs.existsSync(SAHI)) {
  const s = JSON.parse(fs.readFileSync(SAHI, 'utf8')).NIFTY as number[][];
  const res: Record<string, { n: number; eq: number; within1: number }> = {};
  let rangeN = 0, hiGap = 0, loGap = 0;
  for (const off of [3, 4, 5]) res[`spot[label+${off}] vs sahi5m.close`] = { n: 0, eq: 0, within1: 0 };
  res['spot[label+0] vs sahi5m.open'] = { n: 0, eq: 0, within1: 0 };
  for (const [ms, o, h, l, c] of s) {
    const sec = ms / 1000; const d = istDate(sec); const mm = istMinute(sec); const sm = spotByDate.get(d); if (!sm) continue;
    for (const off of [3, 4, 5]) { const v = sm.get(mm + off); if (v == null) continue; const r = res[`spot[label+${off}] vs sahi5m.close`]; r.n++; const df = Math.abs(v - c / 100); if (df < 0.001) r.eq++; if (df <= 1) r.within1++; }
    const v0 = sm.get(mm); if (v0 != null) { const r = res['spot[label+0] vs sahi5m.open']; r.n++; const df = Math.abs(v0 - o / 100); if (df < 0.001) r.eq++; if (df <= 1) r.within1++; }
    const closes = [0, 1, 2, 3, 4].map((k) => sm.get(mm + k)).filter((x): x is number => x != null);
    if (closes.length === 5) { rangeN++; hiGap += h / 100 - Math.max(...closes); loGap += Math.min(...closes) - l / 100; }
  }
  labelCheck = { ...res, closeOnlyRangeUnderstatement: { bars: rangeN, avgHighMinusMaxClosePts: +(hiGap / rangeN).toFixed(2), avgMinCloseMinusLowPts: +(loGap / rangeN).toFixed(2) } };
}

// Other tars: structure and coverage only
const other: Record<string, unknown> = {};
for (const tar of ['dhan_rolling_alt_M1.tar', 'dhan_live_expiry_contracts.tar']) {
  const f = path.join(DIR, tar); if (!fs.existsSync(f)) continue;
  const names = listTar(f).map((e) => e.name);
  const nifty = names.filter((n) => n.includes('NIFTY_'));
  const sample = listTar(f).find((e) => e.name.includes('NIFTY_'));
  const j = sample ? readJsonGz<any>(f, sample) : null;
  other[tar] = { files: names.length, niftyFiles: nifty.length, first: nifty[0], last: nifty.at(-1), sampleTopKeys: j ? Object.keys(j) : [],
    sampleContractKeys: j?.contracts ? Object.keys(j.contracts).slice(0, 3) : undefined, sampleSeriesKeys: j?.series ? Object.keys(j.series).length : undefined,
    sampleFields: j?.contracts ? Object.keys((Object.values(j.contracts)[0] as any).data) : j?.series ? Object.keys(Object.values(j.series)[0] as any) : undefined };
}

const summary = { files, emptyFiles, tradingDates: list.length, first: list[0].date, last: list.at(-1)!.date, duplicateDates: dupDates, weekdaysWithoutData: noData, labelCheck, other };
fs.writeFileSync(path.join(OUT, 'inspection.json'), JSON.stringify({ summary, days: list }, null, 1));
console.log(JSON.stringify(summary, null, 1).slice(0, 6000));
