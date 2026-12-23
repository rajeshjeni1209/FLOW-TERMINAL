/*
 * Does the Sahi stream send one update per TRADE, or snapshots that bundle several trades? (user, 2026-12-19)
 *   cd apps/server && npx tsx probes/sahi-tick-granularity.ts [--minutes 15]
 * Run during market hours (09:15–15:30 IST). This decides how exact the footprint can be.
 *
 * Method: stream the nearest NIFTY and SENSEX index futures and their ATM CE (nearest expiry) in DEPTH mode for N minutes.
 * For each update that adds volume, compare the volume added (volume_today difference) with the last trade quantity (LTQ):
 *   added == LTQ → that update is exactly one trade (or trades we cannot tell apart);
 *   added  > LTQ → several trades were bundled into one update (their prices/sides are lost);
 * "exact volume share" = volume arriving in one-trade updates / all volume. High (≥ 90 %) → the footprint is close to
 * trade-exact; low → it is a snapshot approximation.
 *
 * Safety: its own market-data stream connection (1 of the 5 Sahi allows per token) with the cached marketdata.read token
 * via SahiAuthService; no order endpoint. Nothing is written to flow.sqlite except a token the auth service may cache.
 * Results go to data/research-probes/tick-granularity-<run>/ (gitignored). Lives outside src/: not part of the app.
 */
import fs from 'node:fs';
import path from 'node:path';
import { isRegularSession, type LiveTick } from '@flow/shared';
import { SERVER_ROOT } from '../src/config.js';
import { sqliteDb } from '../src/db/database.js';
import { SahiAuthService } from '../src/infrastructure/SahiAuthService.js';
import { SahiMarketDataProvider } from '../src/infrastructure/SahiMarketDataProvider.js';
import { SahiRestMarketDataProvider } from '../src/infrastructure/SahiRestMarketDataProvider.js';
import { OptionResolver, optionUniverse } from '../src/strategy/options.js';

const minutes = Number(process.argv[process.argv.indexOf('--minutes') + 1]) || 15;
if (!isRegularSession(Date.now())) { console.error('Market is closed — run this between 09:15 and 15:30 IST on a trading day.'); process.exit(1); }

const toIso = (d: string) => d.split('-').reverse().join('-');
const today = new Date(Date.now() + 19_800_000).toISOString().slice(0, 10);
function nearestFuture(symbol: string) {
  const rows = sqliteDb.prepare("SELECT id, symbol, expiry_date FROM instruments WHERE underlying_symbol = ? AND instrument_type = 'FUTIDX'").all(symbol) as { id: number; symbol: string | null; expiry_date: string }[];
  return rows.filter(r => toIso(r.expiry_date) >= today).sort((a, b) => toIso(a.expiry_date).localeCompare(toIso(b.expiry_date)))[0] ?? null;
}

// The Sahi rate limiter waits on unref'd timers; keep the process alive until process.exit at the end.
setInterval(() => {}, 1 << 30);
const auth = new SahiAuthService();
const rest = new SahiRestMarketDataProvider(auth);
const targets: { id: number; label: string }[] = [];
for (const u of ['NIFTY', 'SENSEX']) {
  const fut = nearestFuture(u);
  if (!fut) { console.warn(`No ${u} future in the scrip master — skipped`); continue; }
  targets.push({ id: fut.id, label: `${fut.symbol ?? u} (future)` });
  const ltp = (await rest.getQuotes([fut.id]))[String(fut.id)]?.lastTradePrice;
  const ce = ltp ? new OptionResolver(optionUniverse(u)).resolve(Date.now(), ltp, 'CE', 'ATM') : null;
  if (ce) targets.push({ id: ce.id, label: `${ce.symbol ?? u + ' ATM CE'} (option)` });
}
if (!targets.length) { console.error('No instruments resolved.'); process.exit(1); }
console.log(`Streaming ${targets.map(t => t.label).join(', ')} in DEPTH mode for ${minutes} min…`);

type Acc = { updates: number; withVolume: number; volume: number; oneTrade: number; bundled: number; ltqAbove: number; exactVolume: number; maxBundle: number;
  noDepthQuote: number; lastTime: number | null; gapsMs: number[]; prevVol: number | null; prevLtt: number | null; lttUnchangedVolUp: number };
const acc = new Map<number, Acc>(targets.map(t => [t.id, { updates: 0, withVolume: 0, volume: 0, oneTrade: 0, bundled: 0, ltqAbove: 0, exactVolume: 0, maxBundle: 0,
  noDepthQuote: 0, lastTime: null, gapsMs: [], prevVol: null, prevLtt: null, lttUnchangedVolUp: 0 }]));

const stream = new SahiMarketDataProvider(auth, (tick: LiveTick) => {
  const a = acc.get(tick.instrumentId), q = tick.quote; if (!a || !q) return;
  a.updates++;
  if (!q.bestBuys?.length && !q.bestSells?.length) a.noDepthQuote++;
  if (a.lastTime != null) a.gapsMs.push(tick.receivedAt - a.lastTime);
  a.lastTime = tick.receivedAt;
  if (a.prevVol != null) {
    const added = q.volumeToday - a.prevVol;
    if (added > 0) {
      a.withVolume++; a.volume += added;
      if (added === q.lastTradeQty) { a.oneTrade++; a.exactVolume += added; }
      else if (added > q.lastTradeQty) { a.bundled++; a.maxBundle = Math.max(a.maxBundle, q.lastTradeQty ? added / q.lastTradeQty : 0); }
      else a.ltqAbove++;
      if (q.lastTradeTime != null && q.lastTradeTime === a.prevLtt) a.lttUnchangedVolUp++;
    }
  }
  a.prevVol = q.volumeToday; a.prevLtt = q.lastTradeTime;
}, () => undefined);
await stream.startSubscriptions(targets.map(t => t.id), 'DEPTH');
await new Promise(r => setTimeout(r, minutes * 60_000));
stream.stop();

const pct = (x: number, n: number) => (n ? `${(100 * x / n).toFixed(1)}%` : '—');
const median = (xs: number[]) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
const report = targets.map(t => {
  const a = acc.get(t.id)!;
  return { instrument: t.label, id: t.id, updates: a.updates, updatesAddingVolume: a.withVolume, volume: a.volume,
    oneTradeUpdates: pct(a.oneTrade, a.withVolume), bundledUpdates: pct(a.bundled, a.withVolume), ltqLargerThanAdded: pct(a.ltqAbove, a.withVolume),
    exactVolumeShare: pct(a.exactVolume, a.volume), largestBundleVsLtq: +a.maxBundle.toFixed(1),
    medianGapMs: median(a.gapsMs), updatesWithoutDepth: pct(a.noDepthQuote, a.updates), volumeUpWithSameTradeTime: pct(a.lttUnchangedVolUp, a.withVolume) };
});
const verdict = report.map(r => {
  const share = parseFloat(r.exactVolumeShare);
  return `${r.instrument}: ${Number.isNaN(share) ? 'no volume seen' : share >= 90 ? 'close to one update per trade — footprint ≈ trade-exact' : share >= 60 ? 'partly bundled — footprint is a fair approximation' : 'mostly bundled snapshots — footprint is a rough approximation'} (exact volume share ${r.exactVolumeShare})`;
});
const outDir = path.join(SERVER_ROOT, 'data', 'research-probes', `tick-granularity-${new Date().toISOString().replace(/[:.]/g, '-')}`);
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify({ minutes, ranAt: new Date().toISOString(), report, verdict }, null, 2));
console.table(report);
console.log(verdict.join('\n'));
console.log(`Saved: ${outDir}`);
process.exit(0);
