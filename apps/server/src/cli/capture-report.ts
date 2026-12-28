/*
 * Order-flow capture reports (market data only).
 *   npm run capture:report -- --date 2026-12-30 [--dir <root>] [--out <file.md>]   # one day, from the server's analysis.json
 *   ... --recompute           # re-read the raw files; Sahi 1-minute candles are fetched for the volume comparison
 *   npm run capture:report -- --all [--dhan <csv>]                                 # all days: sign differences + Dhan consistency check
 */
import fs from 'node:fs';
import path from 'node:path';
import { istTimeOnDay } from '@flow/shared';
import { config, SERVER_ROOT } from '../config.js';
import { analyzeDay, readDhanCsv, renderDayReport, summarizeDays, type DayAnalysis } from '../capture/analysis.js';

const args = process.argv.slice(2);
const opt = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const root = path.resolve(opt('dir') ?? config.ORDERFLOW_CAPTURE_DIR);
const load = (day: string) => JSON.parse(fs.readFileSync(path.join(root, day, 'analysis.json'), 'utf8')) as DayAnalysis;

if (args.includes('--all')) {
  const days = fs.existsSync(root) ? fs.readdirSync(root).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d) && fs.existsSync(path.join(root, d, 'analysis.json'))).sort().map(load) : [];
  const s = summarizeDays(days, readDhanCsv(path.resolve(opt('dhan') ?? path.join(SERVER_ROOT, '../../backtest_cvd_orb/dhan_first_hour_cvd.csv'))));
  const n = (v: number | null, unit = '') => (v == null ? '—' : v.toFixed(2) + unit);
  console.log(`Captured sessions: ${s.sessions}; valid for Setup 1: ${s.validSetup1Sessions}`);
  console.log(`First-hour estimated CVD sign differs between the two methods: ${s.firstHourSignDiffers.count} of ${s.firstHourSignDiffers.of} sessions`);
  console.log(s.dhan.ready
    ? `Dhan check (${s.dhan.matched} sessions): sign agreement ${n(s.dhan.signAgreementPrevQuote, '%')} / ${n(s.dhan.signAgreementSameQuote, '%')}, correlation ${n(s.dhan.correlationPrevQuote)} / ${n(s.dhan.correlationSameQuote)} (previous-tick / same-tick quote)`
    : `Dhan check: ${s.dhan.matched} of ${s.dhan.needed} sessions entered — nothing is reported before ${s.dhan.needed}.`);
  console.log(s.dhan.note);
} else {
  const day = opt('date');
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) { console.error('Usage: npm run capture:report -- --date YYYY-MM-DD [--recompute] [--out file.md] | --all [--dhan csv]'); process.exit(1); }
  let analysis: DayAnalysis;
  if (args.includes('--recompute')) {
    const { SahiAuthService } = await import('../infrastructure/SahiAuthService.js');
    const { SahiRestMarketDataProvider } = await import('../infrastructure/SahiRestMarketDataProvider.js');
    const rest = new SahiRestMarketDataProvider(new SahiAuthService());
    const at = (t: string) => istTimeOnDay(Date.parse(`${day}T06:00:00Z`), t);
    analysis = await analyzeDay(path.join(root, day), { candles: async id => (await rest.getCandles(id, '1m', at('09:15'), at('15:30') - 1)).candles as number[][] });
  } else analysis = load(day);
  const md = renderDayReport(analysis), out = opt('out');
  if (out) { fs.writeFileSync(path.resolve(out), md); console.log(`Written: ${path.resolve(out)}`); } else console.log(md);
}
