import type { LevelBar } from '@flow/shared';
import type { Gateway } from '../api/Gateway.js';
import { sqliteDb } from '../db/database.js';
import type { SahiMarketDataProvider } from '../infrastructure/SahiMarketDataProvider.js';
import type { SahiRestMarketDataProvider } from '../infrastructure/SahiRestMarketDataProvider.js';
import { OptionResolver, optionUniverse, underlyingSymbol } from '../strategy/options.js';
import type { AutoPaperDeps } from './engine.js';

const toBars = (rows: unknown[]): LevelBar[] => (rows as number[][]).filter(r => Array.isArray(r) && r.length >= 5)
  .map(r => ({ timestamp: Number(r[0]), open: Number(r[1]), high: Number(r[2]), low: Number(r[3]), close: Number(r[4]) }))
  .sort((a, b) => a.timestamp - b.timestamp);

/** Real Sahi data for the auto PAPER engine (market-data token only; no order endpoint is reachable from here). */
export function autoPaperDeps(rest: SahiRestMarketDataProvider, stream: SahiMarketDataProvider, gateway: Gateway, log: AutoPaperDeps['log']): AutoPaperDeps {
  const names = new Map<number, string>();
  return {
    candles: async (id, size, from, to) => toBars((await rest.getCandles(id, size, from, to, false, false)).candles),
    quote: async id => (await rest.getQuotes([id]))[String(id)]?.lastTradePrice ?? null,
    tick: id => gateway.latestTick(id),
    pin: ids => stream.pin(ids, 'QUOTE'),
    contract: async (underlyingId, at, spot, type) => {
      const symbol = await underlyingSymbol(underlyingId, rest);
      return symbol ? new OptionResolver(optionUniverse(symbol)).resolve(at, spot, type, 'ATM') : null;
    },
    name: id => {
      if (!names.has(id)) {
        const r = sqliteDb.prepare('SELECT symbol, company_name FROM instruments WHERE id = ?').get(id) as { symbol: string | null; company_name: string | null } | undefined;
        names.set(id, r?.symbol ?? r?.company_name ?? `#${id}`);
      }
      return names.get(id)!;
    },
    isDerivative: id => {
      const r = sqliteDb.prepare('SELECT option_type, instrument_type FROM instruments WHERE id = ?').get(id) as { option_type: string | null; instrument_type: string | null } | undefined;
      return !!r && (r.option_type === 'CE' || r.option_type === 'PE' || /FUT/i.test(r.instrument_type ?? ''));
    },
    log
  };
}
