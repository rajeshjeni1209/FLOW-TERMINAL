import type { Gateway } from '../api/Gateway.js';
import { autoPaperDeps } from '../autopaper/deps.js';
import type { SahiMarketDataProvider } from '../infrastructure/SahiMarketDataProvider.js';
import type { SahiRestMarketDataProvider } from '../infrastructure/SahiRestMarketDataProvider.js';
import { OptionResolver, optionUniverse, underlyingSymbol } from '../strategy/options.js';
import type { StraddleDeps } from './engine.js';

const RESOLVER_TTL_MS = 10 * 60_000;

/** Real Sahi data for the straddle PAPER engine (market-data token only; no order endpoint is reachable from here). */
export function straddleDeps(rest: SahiRestMarketDataProvider, stream: SahiMarketDataProvider, gateway: Gateway, log: StraddleDeps['log']): StraddleDeps {
  const base = autoPaperDeps(rest, stream, gateway, log);
  const resolvers = new Map<string, { at: number; resolver: OptionResolver }>();
  const resolverFor = (symbol: string, now: number) => {
    const c = resolvers.get(symbol);
    if (c && now - c.at < RESOLVER_TTL_MS) return c.resolver;
    const resolver = new OptionResolver(optionUniverse(symbol));
    resolvers.set(symbol, { at: now, resolver });
    return resolver;
  };
  return {
    candles: (id, size, from, to) => base.candles(id, size, from, to),
    quote: base.quote,
    tick: base.tick,
    pin: base.pin,
    contract: base.contract,
    wingContract: async (underlyingId, at, spot, type, steps) => {
      const symbol = await underlyingSymbol(underlyingId, rest);
      return symbol ? resolverFor(symbol, Date.now()).resolve(at, spot, type, 'OTM', steps) : null;
    },
    nearestExpiry: async (underlyingId, at) => {
      const symbol = await underlyingSymbol(underlyingId, rest);
      return symbol ? resolverFor(symbol, Date.now()).nearestExpiry(at) : null;
    },
    name: base.name,
    isDerivative: base.isDerivative,
    log
  };
}
