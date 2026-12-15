/*
 * Phase 0.5 — small READ-ONLY Sahi probes for the Historical Options Research Engine.
 *   cd apps/server && npx tsx probes/sahi-history-probe.ts
 *
 * A. Do candles come back for an option contract after it has expired?
 * B. Do option candles carry OI with oi=true, per timeframe, and how far back does option history go?
 * C. Does the option chain return IV and Greeks?
 *
 * Safety: marketdata.read token via the existing SahiAuthService (cached token reused); every request goes through a
 * SahiRateLimiter in background priority plus an extra pause; GET market-data endpoints only. Responses are fetched
 * directly (not via SahiRestMarketDataProvider) so nothing is written to flow.sqlite. Raw responses are saved,
 * unmodified, under data/research-probes/<run>/ (gitignored). The token is never printed or saved.
 * Lives outside src/: not part of the build, the app or the tests.
 */
import fs from 'node:fs';
import path from 'node:path';
import { config, SERVER_ROOT } from '../src/config.js';
import { sqliteDb } from '../src/db/database.js';
import { SahiAuthService } from '../src/infrastructure/SahiAuthService.js';
import { SahiRateLimiter, bucketFor, inBackground } from '../src/infrastructure/SahiRateLimiter.js';

const EXTRA_PAUSE_MS = 1200;
const runId = new Date().toISOString().replace(/[:.]/g, '-');
const outDir = path.join(SERVER_ROOT, 'data', 'research-probes', runId);
fs.mkdirSync(outDir, { recursive: true });

const auth = new SahiAuthService();
const limiter = new SahiRateLimiter();
let seq = 0;

interface Logged { file: string; path: string; status: number; body: any }

async function get(p: string): Promise<Logged> {
  await new Promise(r => setTimeout(r, EXTRA_PAUSE_MS));
  return inBackground(async () => {
    await limiter.acquire(bucketFor(p));
    const token = await auth.getToken();
    const requestedAt = Date.now();
    const res = await fetch(`${config.SAHI_API_BASE_URL}${p}`, { headers: { Authorization: `Bearer ${token.accessToken}` } });
    const text = await res.text();
    let body: any; try { body = JSON.parse(text); } catch { body = text; }
    const file = `${String(++seq).padStart(2, '0')}.json`;
    fs.writeFileSync(path.join(outDir, file), JSON.stringify({
      source: 'Sahi REST', baseUrl: config.SAHI_API_BASE_URL, path: p, requestedAt: new Date(requestedAt).toISOString(),
      status: res.status, retryAfter: res.headers.get('retry-after'), rawBody: text
    }, null, 1));
    return { file, path: p, status: res.status, body };
  });
}

const ist = (ms: number) => new Date(ms + 19_800_000).toISOString().replace('T', ' ').slice(0, 16);
const isoExpiry = (ddmmyyyy: string) => ddmmyyyy.split('-').reverse().join('-');

type Row = { id: number; symbol: string | null; underlying_symbol: string; option_type: string; expiry_date: string; strike_price: number; instrument_type: string };
const contractsFor = (underlying: string, expiry: string) => sqliteDb.prepare(`SELECT id, symbol, underlying_symbol, option_type, expiry_date, strike_price, instrument_type
  FROM instruments WHERE underlying_symbol=? AND expiry_date=? AND instrument_type IN ('OPTIDX','OPTSTK')`).all(underlying, expiry) as Row[];
const lastClose = (id: number) => (sqliteDb.prepare(`SELECT close FROM candles WHERE instrument_id=? ORDER BY timestamp DESC LIMIT 1`).get(id) as { close: number } | undefined)?.close;
const expiriesOf = (underlying: string) => (sqliteDb.prepare(`SELECT DISTINCT expiry_date FROM instruments WHERE underlying_symbol=? AND instrument_type IN ('OPTIDX','OPTSTK')`).all(underlying) as { expiry_date: string }[])
  .map(r => r.expiry_date).sort((a, b) => isoExpiry(a).localeCompare(isoExpiry(b)));

function atm(underlying: string, expiry: string, spot: number, type: 'CE' | 'PE'): Row | undefined {
  return contractsFor(underlying, expiry).filter(c => c.option_type === type)
    .sort((a, b) => Math.abs(a.strike_price - spot) - Math.abs(b.strike_price - spot))[0];
}

function summariseCandles(r: Logged) {
  const rows: number[][] = Array.isArray(r.body?.candles) ? r.body.candles : [];
  const ts = rows.map(x => x[0]);
  const withOiField = rows.filter(x => x.length > 6).length;
  const oiValues = rows.map(x => x[6]).filter(v => v != null);
  return {
    status: r.status, error: r.status >= 400 ? (r.body?.code ?? r.body?.message ?? r.body) : undefined,
    rows: rows.length, hasMore: r.body?.has_more ?? null,
    first: ts.length ? ist(Math.min(...ts)) : null, last: ts.length ? ist(Math.max(...ts)) : null,
    rowLength: rows.length ? [...new Set(rows.map(x => x.length))] : [],
    rowsWithOiField: withOiField, oiNonZero: oiValues.filter(v => Number(v) > 0).length,
    oiSample: oiValues.slice(-3), topLevelKeys: r.body && typeof r.body === 'object' ? Object.keys(r.body) : [], raw: r.file
  };
}

const candlesPath = (id: number, size: string, from: number, to: number, oi: boolean) =>
  `/v1/marketdata/candles?${new URLSearchParams({ instrument_id: String(id), size, from: String(from), to: String(to), include_partial: 'false', oi: String(oi) })}`;

const now = Date.now();
const report: Record<string, unknown> = { runId, ranAtIST: ist(now), outDir: path.relative(SERVER_ROOT, outDir) };

// Index ids and spots come from the local scrip master / cached candles (no hardcoded ids in logic; looked up by name).
const indexId = (name: string) => (sqliteDb.prepare(`SELECT id FROM instruments WHERE instrument_type='IDX' AND UPPER(company_name)=?`).get(name.toUpperCase()) as { id: number } | undefined)?.id;
const idx = { NIFTY: indexId('Nifty 50'), SENSEX: indexId('Sensex'), BANKNIFTY: indexId('Nifty Bank'), FINNIFTY: indexId('Nifty Fin Service') };
report.indexIds = idx;

// ── A. Expired contract: earliest expiry known locally that is already past its 15:30 IST expiry.
const today = new Date(now + 19_800_000).toISOString().slice(0, 10);
const afterClose = new Date(now + 19_800_000).getUTCHours() * 60 + new Date(now + 19_800_000).getUTCMinutes() >= 15 * 60 + 30;
const expired: Record<string, unknown>[] = [];
for (const u of ['NIFTY', 'SENSEX', 'BANKNIFTY', 'FINNIFTY'] as const) {
  const e = expiriesOf(u)[0];
  if (!e || isoExpiry(e) > today || (isoExpiry(e) === today && !afterClose)) continue;
  const spot = idx[u] ? lastClose(idx[u]!) : undefined;
  if (!spot) continue;
  for (const type of ['CE', 'PE'] as const) {
    const c = atm(u, e, spot, type);
    if (!c) continue;
    const from = now - 60 * 86_400_000;
    const r1 = summariseCandles(await get(candlesPath(c.id, '1m', from, now, true)));
    const rd = summariseCandles(await get(candlesPath(c.id, '1d', 0, now, true)));
    expired.push({ instrumentId: c.id, underlying: u, symbol: c.symbol, type, expiry: isoExpiry(e), strike: c.strike_price / 100,
      requested1m: `${ist(from)} → ${ist(now)}`, oneMinute: r1, daily: rd });
  }
  break; // one expired expiry is enough
}
report.A_expiredContract = expired.length ? expired : 'No locally known contract has expired yet — Probe A not possible.';

// ── B. OI on live option candles, per timeframe; history depth (1d from epoch 0).
const oiProbes: Record<string, unknown>[] = [];
const liveExpiry = (u: string) => expiriesOf(u).find(e => isoExpiry(e) > today);
for (const [u, size, type] of [['SENSEX', '1m', 'CE'], ['BANKNIFTY', '1m', 'PE'], ['NIFTY', '3m', 'CE'], ['NIFTY', '5m', 'CE'], ['NIFTY', '1d', 'CE']] as const) {
  const e = liveExpiry(u); const spot = idx[u] ? lastClose(idx[u]!) : undefined;
  const c = e && spot ? atm(u, e, spot, type) : undefined;
  if (!c) { oiProbes.push({ underlying: u, size, note: 'no contract/spot locally' }); continue; }
  const from = size === '1d' ? 0 : now - 5 * 86_400_000;
  oiProbes.push({ instrumentId: c.id, underlying: u, type, expiry: isoExpiry(e!), strike: c.strike_price / 100, size, request: 'oi=true',
    result: summariseCandles(await get(candlesPath(c.id, size, from, now, true))) });
}
// Same 1m contract with oi=false, to compare row shape.
const s = idx.SENSEX && liveExpiry('SENSEX') ? atm('SENSEX', liveExpiry('SENSEX')!, lastClose(idx.SENSEX)!, 'CE') : undefined;
if (s) oiProbes.push({ instrumentId: s.id, underlying: 'SENSEX', size: '1m', request: 'oi=false', result: summariseCandles(await get(candlesPath(s.id, '1m', now - 5 * 86_400_000, now, false))) });
// A stock option (nearest expiry, ATM by the stock's cached close if any; otherwise middle strike).
const stock = sqliteDb.prepare(`SELECT i.underlying_symbol u FROM instruments i WHERE i.instrument_type='OPTSTK' GROUP BY i.underlying_symbol ORDER BY COUNT(*) DESC LIMIT 1`).get() as { u: string } | undefined;
if (stock) {
  const e = liveExpiry(stock.u)!;
  const cash = sqliteDb.prepare(`SELECT id FROM instruments WHERE symbol=? AND instrument_type='STK' AND exchange='NSE'`).get(stock.u) as { id: number } | undefined;
  const ce = contractsFor(stock.u, e).filter(c => c.option_type === 'CE').sort((a, b) => a.strike_price - b.strike_price);
  const spot = cash ? lastClose(cash.id) : undefined;
  const c = spot ? atm(stock.u, e, spot, 'CE') : ce[Math.floor(ce.length / 2)];
  if (c) {
    oiProbes.push({ instrumentId: c.id, underlying: stock.u, type: 'CE', expiry: isoExpiry(e), strike: c.strike_price / 100, size: '1m', request: 'oi=true', strikeChoice: spot ? 'ATM by cached cash close' : 'middle strike (no cached spot)',
      result: summariseCandles(await get(candlesPath(c.id, '1m', now - 5 * 86_400_000, now, true))) });
    oiProbes.push({ instrumentId: c.id, underlying: stock.u, size: '1d', request: 'oi=true (history depth)', result: summariseCandles(await get(candlesPath(c.id, '1d', 0, now, true))) });
  }
}
report.B_optionOi = oiProbes;

// ── C. Option chain IV / Greeks, nearest expiry per index (+ the stock).
const chainProbes: Record<string, unknown>[] = [];
for (const [name, id] of Object.entries(idx)) {
  if (!id) continue;
  const ex = await get(`/v1/marketdata/optionchain/expiries?underlying_id=${id}`);
  const expiry = Array.isArray(ex.body?.expiries) ? ex.body.expiries[0] : undefined;
  if (!expiry) { chainProbes.push({ underlying: name, expiriesStatus: ex.status, note: 'no expiries' }); continue; }
  const ch = await get(`/v1/marketdata/optionchain?${new URLSearchParams({ underlying_id: String(id), expiry })}`);
  const strikes: any[] = Array.isArray(ch.body?.strikes) ? ch.body.strikes : [];
  const legs = strikes.flatMap(st => [st.ce, st.pe]).filter(Boolean);
  const legKeys = [...new Set(legs.flatMap(l => Object.keys(l)))].sort();
  const count = (f: (l: any) => boolean) => legs.filter(f).length;
  const greekNames = ['delta', 'gamma', 'theta', 'vega'];
  chainProbes.push({
    underlying: name, underlyingId: id, expiry, status: ch.status, strikes: strikes.length, legs: legs.length,
    topLevelKeys: ch.body && typeof ch.body === 'object' ? Object.keys(ch.body) : [], legKeys,
    iv: { fieldPresent: legKeys.includes('implied_volatility'), nonNull: count(l => l.implied_volatility != null) },
    greeks: { fieldPresent: legKeys.includes('greeks'), nonNull: count(l => l.greeks != null),
      perGreekNonNull: Object.fromEntries(greekNames.map(g => [g, count(l => l.greeks?.[g] != null)])) },
    oiNonNull: count(l => l.open_interest != null), raw: ch.file
  });
}
report.C_optionChain = chainProbes;
report.requests = seq;

fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 1));
console.log(JSON.stringify(report, (k, v) => (k === 'raw' ? undefined : v), 1));
