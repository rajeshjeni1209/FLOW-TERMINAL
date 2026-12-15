import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { parse } from 'csv-parse/sync';
import { sqliteDb } from '../db/database.js';

/*
 * Sahi has no sector data. Sectors come from NSE's public Nifty 500 constituent list (column "Industry"),
 * which covers almost every F&O stock. It is reference data only — no prices come from here.
 */
export const SECTOR_SOURCE_URL = 'https://www.niftyindices.com/IndexConstituent/ind_nifty500list.csv';
const REFRESH_MS = 7 * 86_400_000;

export function parseNifty500(csv: string): { symbol: string; industry: string }[] {
  const rows = parse(csv, { columns: true, skip_empty_lines: true, trim: true, bom: true }) as Record<string, string>[];
  return rows.filter(r => r.Symbol && r.Industry).map(r => ({ symbol: r.Symbol, industry: r.Industry }));
}

export function sectorsInfo(): { count: number; fetchedAt: number | null } {
  const row = sqliteDb.prepare(`SELECT COUNT(*) AS count, MAX(fetched_at) AS fetchedAt FROM sectors`).get() as { count: number; fetchedAt: number | null };
  return row;
}

/** Copy of the list saved in the repo (downloaded 2026-12-15) — used when the site cannot be reached. */
const BUNDLED_COPY = fileURLToPath(new URL('../../reference/nifty500-industries.csv', import.meta.url));
const looksLikeList = (text: string) => /^﻿?Company Name,Industry,Symbol/.test(text);

/** niftyindices.com sometimes rejects Node's TLS client (bot protection) but serves curl, which ships with Windows 10/11. */
async function download(): Promise<{ text: string; source: string } | null> {
  try {
    const response = await fetch(SECTOR_SOURCE_URL, { headers: { 'user-agent': 'Mozilla/5.0', accept: '*/*' } });
    const text = await response.text();
    if (response.ok && looksLikeList(text)) return { text, source: 'NSE Nifty 500 list (niftyindices.com)' };
  } catch { /* fall through to curl */ }
  try {
    const { stdout } = await promisify(execFile)('curl', ['-sL', '--max-time', '30', '-A', 'Mozilla/5.0', SECTOR_SOURCE_URL], { maxBuffer: 5 * 1024 * 1024, windowsHide: true });
    if (looksLikeList(stdout)) return { text: stdout, source: 'NSE Nifty 500 list (niftyindices.com)' };
  } catch { /* fall through to the bundled copy */ }
  return null;
}

/**
 * Refreshes the list when it is missing or older than a week. A failed download keeps the previous list;
 * with no list at all, the bundled copy is loaded (and labelled as such).
 */
export async function refreshSectorsIfStale(force = false): Promise<{ rows: number; source: string } | null> {
  const info = sectorsInfo();
  if (!force && info.count && info.fetchedAt && Date.now() - info.fetchedAt < REFRESH_MS) return null;
  let got = await download();
  if (!got && info.count) throw new Error('Sector list download failed; keeping the previous list');
  if (!got) got = { text: readFileSync(BUNDLED_COPY, 'utf8'), source: 'NSE Nifty 500 list (bundled copy, 2026-12-15)' };
  const rows = parseNifty500(got.text);
  if (rows.length < 100) throw new Error(`Sector list looks wrong (${rows.length} rows); keeping the previous list`);
  const now = Date.now();
  const upsert = sqliteDb.prepare(`INSERT INTO sectors(symbol,industry,source,fetched_at) VALUES(?,?,?,?)
    ON CONFLICT(symbol) DO UPDATE SET industry=excluded.industry, source=excluded.source, fetched_at=excluded.fetched_at`);
  sqliteDb.transaction(() => { for (const r of rows) upsert.run(r.symbol, r.industry, got.source, now); })();
  return { rows: rows.length, source: got.source };
}

export function sectorsSource(): string | null {
  return (sqliteDb.prepare(`SELECT source FROM sectors ORDER BY fetched_at DESC LIMIT 1`).get() as { source: string } | undefined)?.source ?? null;
}

export function sectorMap(): Map<string, string> {
  const rows = sqliteDb.prepare(`SELECT symbol, industry FROM sectors`).all() as { symbol: string; industry: string }[];
  return new Map(rows.map(r => [r.symbol, r.industry]));
}
