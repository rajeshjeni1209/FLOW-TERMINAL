// Aggregates out/inspection.json into the tables used by DATA_REPORT.md (prints markdown to stdout).
import fs from 'node:fs';
import path from 'node:path';
const OUT = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', 'out');
const { summary, days } = JSON.parse(fs.readFileSync(path.join(OUT, 'inspection.json'), 'utf8'));
const by = (k: (d: any) => string) => { const m = new Map<string, any[]>(); for (const d of days) (m.get(k(d)) ?? m.set(k(d), []).get(k(d))!).push(d); return m; };
const pct = (a: number, b: number) => (b ? ((a / b) * 100).toFixed(2) + ' %' : '-');
console.log('summary', { files: summary.files, emptyFiles: summary.emptyFiles, dates: summary.tradingDates, first: summary.first, last: summary.last, dup: summary.duplicateDates.length });
console.log('\n| Year | Sessions | Full (375 labels) | Short | Weekend sessions | Missing minutes | Bad OHLC | Non-positive | Zero volume | OI missing | IV missing | Leg-minutes |');
console.log('|---|---|---|---|---|---|---|---|---|---|---|---|');
for (const [y, a] of by((d) => d.date.slice(0, 4))) {
  const s = (k: string) => a.reduce((t: number, d: any) => t + d[k], 0); const lm = s('legMinutes');
  console.log(`| ${y} | ${a.length} | ${a.filter((d: any) => d.missingInSession === 0).length} | ${a.filter((d: any) => d.missingInSession > 30).length} | ${a.filter((d: any) => d.weekday === 'Sat' || d.weekday === 'Sun').length} | ${s('missingInSession')} | ${s('badOhlc')} (${pct(s('badOhlc'), lm)}) | ${s('nonPositive')} | ${pct(s('zeroVolume'), lm)} | ${pct(s('oiMissing'), lm)} | ${pct(s('ivMissing'), lm)} | ${lm} |`);
}
console.log('\nshort/odd days (missing >30 min, weekend, or out-of-session labels):');
for (const d of days) if (d.missingInSession > 30 || d.weekday === 'Sat' || d.weekday === 'Sun' || d.outOfSession > 0) console.log(' ', d.date, d.weekday, 'labels', d.labels, d.firstLabel + '-' + d.lastLabel, 'missing', d.missingInSession, 'oos', d.outOfSession);
console.log('\nmissing-minute distribution (sessions with 1..30 missing):', days.filter((d: any) => d.missingInSession > 0 && d.missingInSession <= 30).length, 'examples', days.filter((d: any) => d.missingInSession > 0 && d.missingInSession <= 30).slice(0, 8).map((d: any) => `${d.date}:${d.missingInSession}[${d.missingList.slice(0, 4).join(',')}]`).join(' '));
console.log('has 15:30 label', days.filter((d: any) => d.has1530).length, 'dupLabels', days.reduce((t: number, d: any) => t + d.duplicateLabels, 0), 'fileErrors days', days.filter((d: any) => d.fileErrors > 0).length);
console.log('spot bad minutes', days.reduce((t: number, d: any) => t + d.spotBad, 0), 'days with spot jump >1%/min', days.filter((d: any) => d.spotMaxJumpPct > 1).map((d: any) => d.date + ':' + d.spotMaxJumpPct).join(' '));
console.log('strike step', [...by((d) => String(d.strikeStep))].map(([k, a]) => `${k}: ${a.length} (${a[0].date}..${a.at(-1).date})`).join('; '));
console.log('ATM != nearest strike minutes', days.reduce((t: number, d: any) => t + d.atmOffSpot, 0));
const g = days.filter((d: any) => d.contractGap != null); console.log('same-contract (10:15 ATM CE) missing minutes 10:15-15:15: days with gap', g.filter((d: any) => d.contractGap > 0).length, 'of', g.length, 'max', Math.max(...g.map((d: any) => d.contractGap)), 'days with gap>30', g.filter((d: any) => d.contractGap > 30).map((d: any) => d.date + ':' + d.contractGap).join(' '));
// expiry inference
const ex = days.filter((d: any) => d.rollRatio != null && d.rollRatio > 1.6);
console.log('\nrollRatio distribution: >1.6', ex.length, ' 1.2-1.6', days.filter((d: any) => d.rollRatio > 1.2 && d.rollRatio <= 1.6).length);
for (const [y, a] of by((d) => d.date.slice(0, 7))) { const e = a.filter((d: any) => d.rollRatio > 1.6); process.stdout.write(`${y}:${e.map((d: any) => d.date.slice(8) + d.weekday[0] + d.weekday[1]).join(',')}  `); }
console.log('\n\nexpiry weekday by year:'); for (const [y, a] of by((d) => d.date.slice(0, 4))) { const c: any = {}; for (const d of a.filter((d: any) => d.rollRatio > 1.6)) c[d.weekday] = (c[d.weekday] ?? 0) + 1; console.log(' ', y, JSON.stringify(c)); }
console.log('ambiguous (1.2-1.6):', days.filter((d: any) => d.rollRatio > 1.2 && d.rollRatio <= 1.6).map((d: any) => d.date + d.weekday + ':' + d.rollRatio).join(' '));
console.log('\nweekdays without data', summary.weekdaysWithoutData.length, summary.weekdaysWithoutData.join(' '));
