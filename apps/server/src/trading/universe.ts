import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'csv-parse/sync';
import { sqliteDb } from '../db/database.js';

/*
 * Trading universe: NSE Nifty 50 constituents (reference list from niftyindices.com, saved in the repo on
 * 2026-12-15 — membership changes twice a year; refresh the file then). Sahi has no index-membership data.
 * Instrument IDs and lot sizes always come from the Sahi scrip master; nothing is hardcoded.
 */
export const NIFTY50_FILE = fileURLToPath(new URL('../../reference/nifty50list.csv', import.meta.url));

export interface UniverseStock { instrumentId: number; symbol: string; sector: string; lotSize: number; tickSize: number | null }

export function loadNifty50(file = NIFTY50_FILE): { stocks: UniverseStock[]; unmapped: string[] } {
  const rows = parse(readFileSync(file, 'utf8'), { columns: true, skip_empty_lines: true, trim: true, bom: true }) as Record<string, string>[];
  const find = sqliteDb.prepare(`SELECT id, lot_size, tick_size FROM instruments WHERE exchange='NSE' AND instrument_type='STK' AND series='EQ' AND symbol=?`);
  const stocks: UniverseStock[] = []; const unmapped: string[] = [];
  for (const r of rows) {
    const hit = find.get(r.Symbol) as { id: number; lot_size: number | null; tick_size: number | null } | undefined;
    if (!hit || !hit.lot_size) { unmapped.push(r.Symbol); continue; }
    stocks.push({ instrumentId: hit.id, symbol: r.Symbol, sector: r.Industry, lotSize: hit.lot_size, tickSize: hit.tick_size });
  }
  return { stocks, unmapped };
}
