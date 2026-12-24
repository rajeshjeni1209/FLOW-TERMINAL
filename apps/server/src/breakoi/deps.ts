import type { Gateway } from '../api/Gateway.js';
import { autoPaperDeps } from '../autopaper/deps.js';
import type { SahiMarketDataProvider } from '../infrastructure/SahiMarketDataProvider.js';
import type { SahiRestMarketDataProvider } from '../infrastructure/SahiRestMarketDataProvider.js';
import { OptionResolver, optionUniverse, underlyingSymbol } from '../strategy/options.js';
import type { BreakOiDeps } from './engine.js';

const RESOLVER_TTL_MS = 10 * 60_000;

/** Real Sahi data for the range-break + OI PAPER engine (market-data token only; no order endpoint is reachable from here). */
export function breakOiDeps(rest: SahiRestMarketDataProvider, stream: SahiMarketDataProvider, gateway: Gateway, log: BreakOiDeps['log']): BreakOiDeps {
  const base = autoPaperDeps(rest, stream, gateway, log);
  const resolvers = new Map<string, { at: number; resolver: OptionResolver }>();
  const resolverFor = async (underlyingId: number) => {
    const symbol = await underlyingSymbol(underlyingId, rest);
    if (!symbol) return null;
    const c = resolvers.get(symbol);
    if (c && Date.now() - c.at < RESOLVER_TTL_MS) return c.resolver;
    const resolver = new OptionResolver(optionUniverse(symbol));
    resolvers.set(symbol, { at: Date.now(), resolver });
    return resolver;
  };
  return {
    candles: (id, from, to) => base.candles(id, '1m', from, to),
    // Option candles with oi=true carry OI as the 7th field (VERIFIED, DEVELOPMENT_STATUS.md).
    oiCandles: async (id, from, to) => ((await rest.getCandles(id, '1m', from, to, false, true)).candles as number[][])
      .filter(r => Array.isArray(r) && r.length >= 7 && Number(r[6]) > 0)
      .map(r => ({ timestamp: Number(r[0]), oi: Number(r[6]) }))
      .sort((a, b) => a.timestamp - b.timestamp),
    quote: base.quote,
    tick: base.tick,
    pin: base.pin,
    contract: async (underlyingId, at, spot, type) => (await resolverFor(underlyingId))?.resolve(at, spot, type, 'ATM') ?? null,
    band: async (underlyingId, at, spot, n) => (await resolverFor(underlyingId))?.band(at, spot, n) ?? [],
    name: base.name,
    isDerivative: base.isDerivative,
    log
  };
}
