// Read-only Sahi market-data fetch for the backtest. Calls ONLY GET /v1/marketdata/candles.
// The bearer token comes from the env var SAHI_TOKEN (a marketdata.read token); it is never printed or written.
// Usage: SAHI_TOKEN=... node fetch-sahi.mjs <outDir>
import fs from 'node:fs';
import path from 'node:path';

const BASE = 'https://direct.sahi.com';
const TOKEN = process.env.SAHI_TOKEN;
const OUT = process.argv[2];
if (!TOKEN || !OUT) { console.error('need SAHI_TOKEN env and outDir'); process.exit(1); }
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ist = (d) => Date.parse(`${d}T00:00:00+05:30`);

async function page(id, size, from, to) {
  const q = new URLSearchParams({ instrument_id: String(id), size, from: String(from), to: String(to), include_partial: 'false', oi: 'false' });
  for (let attempt = 0; attempt < 5; attempt++) {
    await sleep(1100); // Sahi candles 429 at ~1.5 req/s; stay near 1 req/s
    const r = await fetch(`${BASE}/v1/marketdata/candles?${q}`, { headers: { Authorization: `Bearer ${TOKEN}` } });
    if (r.status === 429) { await sleep(5000 * (attempt + 1)); continue; }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`HTTP ${r.status} ${j.code ?? ''} ${j.message ?? ''}`);
    return j;
  }
  throw new Error('429 repeatedly');
}

async function range(name, id, size, fromDate, toDate) {
  const from = ist(fromDate), rows = new Map();
  let to = ist(toDate) - 1, pages = 0;
  for (;;) {
    const j = await page(id, size, from, to); pages++;
    const got = (j.candles ?? []).filter((c) => Array.isArray(c) && c.length >= 6);
    for (const c of got) rows.set(Number(c[0]), c);
    const oldest = Math.min(...got.map((c) => Number(c[0])));
    if (!j.has_more || !got.length || !(oldest > from)) break;
    to = oldest - 1;
  }
  const candles = [...rows.values()].sort((a, b) => a[0] - b[0]);
  const meta = { name, instrumentId: id, size, from: fromDate, to: toDate, pages, count: candles.length,
    first: candles[0] ? new Date(candles[0][0] + 19800000).toISOString() : null, last: candles.at(-1) ? new Date(candles.at(-1)[0] + 19800000).toISOString() : null,
    fetchedAt: new Date().toISOString(), endpoint: 'GET /v1/marketdata/candles', format: '[openTimeMs, open, high, low, close, volume] prices in paise' };
  fs.writeFileSync(path.join(OUT, `${name}.json`), JSON.stringify({ meta, candles }));
  console.log(JSON.stringify(meta));
}

await range('sahi_india_vix_1d', 10485, '1d', '2021-01-01', '2026-12-27');
await range('sahi_nifty_1d', 10854, '1d', '2021-01-01', '2026-12-27');
await range('sahi_nifty_1m', 10854, '1m', '2024-07-01', '2026-12-27');
