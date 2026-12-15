import { describe, expect, it } from 'vitest';
import { sqliteDb } from '../src/db/database.js';
import { SahiInstrumentProvider } from '../src/infrastructure/SahiInstrumentProvider.js';

const insert = sqliteDb.prepare(`INSERT INTO instruments (id, symbol, company_name, exchange, instrument_type, expiry_date, imported_at) VALUES (?, ?, ?, 'NSE', ?, ?, 1)`);
[
  [1, 'NIFTY1', 'Kotak Nifty ETF', 'ETF', null],
  [2, null, 'NIFTY 50', 'IDX', null],
  [3, 'NIFTY26JANFUT', null, 'FUTIDX', '2026-01-27'],
  [4, null, 'NIFTY', 'IDX', null],
  [5, 'ABC_D', 'Literal underscore', 'STK', null]
].forEach(row => insert.run(...row));

describe('instrument search ranking', () => {
  const provider = new SahiInstrumentProvider();

  it('ranks exact name, then indices, then cash symbols, then derivatives', async () => {
    expect((await provider.search('nifty')).map(r => r.id)).toEqual([4, 2, 1, 3]);
  });

  it('treats LIKE wildcards literally and resolves numeric IDs', async () => {
    expect((await provider.search('C_D')).map(r => r.id)).toEqual([5]);
    expect((await provider.search('3')).map(r => r.id)).toEqual([3]);
  });
});
