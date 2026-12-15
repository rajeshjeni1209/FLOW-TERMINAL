import { parse } from 'csv-parse/sync';
import type { InstrumentSummary } from '@flow/shared';
import type { InstrumentProvider } from '../domain/interfaces.js';
import { sqliteDb } from '../db/database.js';

const MASTER_URL = 'https://assets.sahi.com/external/instruments.csv';

export const SUMMARY_COLUMNS = `id, symbol, company_name AS companyName, exchange, segment, instrument_type AS instrumentType,
  option_type AS optionType, expiry_date AS expiryDate, strike_price AS strikePrice, lot_size AS lotSize`;

/** Start of the current scrip-master day: the most recent 06:00 IST (00:30 UTC). */
export function currentMasterDayStart(now = Date.now()): number {
  const d = new Date(now);
  const boundary = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 0, 30);
  return now >= boundary ? boundary : boundary - 86_400_000;
}

export class SahiInstrumentProvider implements InstrumentProvider {
  /** Last import time, or null when the local master is empty. */
  lastImportedAt(): number | null {
    const row = sqliteDb.prepare(`SELECT MAX(imported_at) AS at FROM instruments`).get() as { at: number | null };
    return row.at;
  }

  /** Downloads the master unless today's copy (since 06:00 IST) is already imported. Returns rows imported, or 0 if skipped. */
  async refreshIfStale(force = false): Promise<number> {
    const last = this.lastImportedAt();
    if (!force && last != null && last >= currentMasterDayStart()) return 0;
    return this.importScripMaster();
  }

  async importScripMaster(): Promise<number> {
    const response = await fetch(MASTER_URL);
    if (!response.ok) throw new Error(`Sahi scrip master download failed (${response.status})`);
    const csv = await response.text();
    const rows = parse(csv, { columns: true, skip_empty_lines: true, relax_column_count: true }) as Record<string, string>[];

    const insert = sqliteDb.prepare(`INSERT INTO instruments (
      id, isin, symbol, company_name, series, underlying_symbol, exchange, segment, token, instrument_type,
      option_type, expiry_date, strike_price, lot_size, tick_size, freeze_quantity, price_precision, price_multiplier, imported_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET isin=excluded.isin, symbol=excluded.symbol, company_name=excluded.company_name,
      series=excluded.series, underlying_symbol=excluded.underlying_symbol, exchange=excluded.exchange,
      segment=excluded.segment, token=excluded.token, instrument_type=excluded.instrument_type,
      option_type=excluded.option_type, expiry_date=excluded.expiry_date, strike_price=excluded.strike_price,
      lot_size=excluded.lot_size, tick_size=excluded.tick_size, freeze_quantity=excluded.freeze_quantity,
      price_precision=excluded.price_precision, price_multiplier=excluded.price_multiplier, imported_at=excluded.imported_at`);

    const importedAt = Date.now();
    const tx = sqliteDb.transaction(() => {
      for (const r of rows) {
        const id = Number(r.id);
        if (!Number.isSafeInteger(id)) continue;
        insert.run(id, r.isin || null, r.symbol || null, r.company_name || null, r.series || null,
          r.underlying_symbol || null, r.exchange || null, r.segment || null, r.token ? Number(r.token) : null,
          r.instrument_type || null, r.option_type || null, r.expiry_date || null,
          r.strike_price ? Math.round(Number(r.strike_price) * 100) : null,
          r.lot_size ? Number(r.lot_size) : null, r.tick_size ? Math.round(Number(r.tick_size) * 100) : null,
          r.freeze_quantity ? Number(r.freeze_quantity) : null, r.price_precision ? Number(r.price_precision) : null,
          r.price_multiplier ? Number(r.price_multiplier) : null, importedAt);
      }
    });
    tx();
    return rows.length;
  }

  /** Ranked: exact symbol, symbol prefix, then substring matches; nearest expiry first for derivatives. */
  async search(query: string, limit = 30): Promise<InstrumentSummary[]> {
    const q = query.trim();
    if (/^\d+$/.test(q)) {
      const byId = await this.getById(Number(q));
      if (byId) return [byId];
    }
    const upper = q.toUpperCase();
    const escaped = upper.replace(/[\\%_]/g, c => `\\${c}`);
    return sqliteDb.prepare(`SELECT ${SUMMARY_COLUMNS} FROM instruments
      WHERE UPPER(symbol) LIKE @contains ESCAPE '\\' OR UPPER(company_name) LIKE @contains ESCAPE '\\' OR UPPER(underlying_symbol) LIKE @contains ESCAPE '\\'
      ORDER BY CASE
        WHEN UPPER(symbol) = @exact OR UPPER(company_name) = @exact THEN 0
        WHEN instrument_type = 'IDX' AND UPPER(COALESCE(symbol, company_name)) LIKE @prefix ESCAPE '\\' THEN 1
        WHEN UPPER(symbol) LIKE @prefix ESCAPE '\\' AND expiry_date IS NULL THEN 2
        WHEN UPPER(symbol) LIKE @prefix ESCAPE '\\' THEN 3
        WHEN UPPER(company_name) LIKE @prefix ESCAPE '\\' THEN 4
        ELSE 5 END,
        expiry_date IS NOT NULL, expiry_date, LENGTH(COALESCE(symbol, company_name)), COALESCE(symbol, company_name)
      LIMIT @limit`).all({ exact: upper, prefix: `${escaped}%`, contains: `%${escaped}%`, limit }) as InstrumentSummary[];
  }

  async getById(id: number): Promise<InstrumentSummary | undefined> {
    return sqliteDb.prepare(`SELECT ${SUMMARY_COLUMNS} FROM instruments WHERE id=?`).get(id) as InstrumentSummary | undefined;
  }
}
