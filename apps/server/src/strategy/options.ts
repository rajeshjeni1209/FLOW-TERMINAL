import { istDayKey, istTimeOnDay, type CandleSize, type OptionLegRef, type StrategyConfig } from '@flow/shared';
import { sqliteDb } from '../db/database.js';
import type { SahiRestMarketDataProvider } from '../infrastructure/SahiRestMarketDataProvider.js';

/*
 * Option-contract selection shared by LIVE evaluation and backtests, so both pick contracts the same way:
 * nearest expiry on/after the decision day → strike nearest to spot (ATM) → ± strikeOffset steps (ITM/OTM).
 * Strikes, expiries and steps come from the scrip master; nothing is hardcoded.
 * The local instruments table is only ever upserted, so contracts stay resolvable after they expire and drop
 * out of Sahi's master — that, plus archived candles, is what makes premium backtests possible at all.
 */

export interface OptionContract { id: number; symbol: string | null; optionType: 'CE' | 'PE'; expiry: string; strike: number; lotSize: number | null }

const toIso = (ddmmyyyy: string) => ddmmyyyy.split('-').reverse().join('-'); // DD-MM-YYYY → YYYY-MM-DD

const symbolCache = new Map<number, string | null>();

/**
 * Underlying symbol of an index/stock as used by its derivatives. Index rows in the Sahi scrip master carry no
 * underlying_symbol, so it is derived from the instrument's own option chain (one REST call, cached).
 */
export async function underlyingSymbol(instrumentId: number, rest?: SahiRestMarketDataProvider): Promise<string | null> {
  if (symbolCache.has(instrumentId)) return symbolCache.get(instrumentId)!;
  let symbol = (sqliteDb.prepare(`SELECT underlying_symbol FROM instruments WHERE id=?`).get(instrumentId) as { underlying_symbol: string | null } | undefined)?.underlying_symbol ?? null;
  if (!symbol && rest) {
    const [expiry] = await rest.getExpiries(instrumentId);
    const chain = expiry ? await rest.getOptionChain(instrumentId, expiry) : null;
    const legId = chain?.strikes.flatMap(s => [s.ce?.instrumentId, s.pe?.instrumentId]).find((x): x is number => x != null);
    symbol = legId ? (sqliteDb.prepare(`SELECT underlying_symbol FROM instruments WHERE id=?`).get(legId) as { underlying_symbol: string | null } | undefined)?.underlying_symbol ?? null : null;
  }
  if (symbol) symbolCache.set(instrumentId, symbol);
  return symbol;
}

/** All option contracts (any expiry, including expired ones still in the local table) for an underlying symbol. */
export function optionUniverse(symbol: string): OptionContract[] {
  return (sqliteDb.prepare(`SELECT id, symbol, option_type, expiry_date, strike_price, lot_size FROM instruments
    WHERE underlying_symbol=? AND instrument_type LIKE 'OPT%' AND option_type IN ('CE','PE') AND expiry_date IS NOT NULL`).all(symbol) as
    { id: number; symbol: string | null; option_type: 'CE' | 'PE'; expiry_date: string; strike_price: number; lot_size: number | null }[])
    .map(r => ({ id: r.id, symbol: r.symbol, optionType: r.option_type, expiry: toIso(r.expiry_date), strike: r.strike_price, lotSize: r.lot_size }));
}

export class OptionResolver {
  private byExpiry = new Map<string, OptionContract[]>();
  private expiries: string[];

  constructor(universe: OptionContract[]) {
    for (const c of universe) { const list = this.byExpiry.get(c.expiry) ?? []; list.push(c); this.byExpiry.set(c.expiry, list); }
    this.expiries = [...this.byExpiry.keys()].sort();
  }

  /**
   * First IST date from which "nearest expiry" is trustworthy with the contracts known locally. Before that, an expiry
   * that has since been dropped by Sahi (and was never imported here) may have been the nearest one.
   *  - If expired expiries are known locally: the day after the latest of them (exact).
   *  - Otherwise: the previous expiry is ESTIMATED as first listed − (second − first) (listed expiry spacing).
   */
  coverageFrom(today: string): { from: string; estimated: boolean } | null {
    const expired = this.expiries.filter(e => e < today);
    const addDays = (iso: string, d: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + d * 86_400_000).toISOString().slice(0, 10);
    if (expired.length) return { from: addDays(expired.at(-1)!, 1), estimated: false };
    const [e1, e2] = this.expiries;
    if (!e1 || !e2) return null;
    const gapDays = Math.round((Date.parse(e2) - Date.parse(e1)) / 86_400_000);
    return { from: addDays(e1, -gapDays + 1), estimated: true };
  }

  /** Nearest expiry still tradable at `timeMs` (expiry day counts until 15:30 IST). */
  nearestExpiry(timeMs: number): string | null {
    const day = istDayKey(timeMs);
    return this.expiries.find(e => e > day || (e === day && timeMs < istTimeOnDay(timeMs, '15:30'))) ?? null;
  }

  /**
   * Contract to buy at `timeMs` with the underlying at `spotPaise`. ITM/OTM move `offset` strikes from ATM
   * (CE: ITM = lower strikes; PE: ITM = higher strikes). Returns null when no listed contract fits.
   */
  resolve(timeMs: number, spotPaise: number, optionType: 'CE' | 'PE', strike: 'ATM' | 'ITM' | 'OTM' = 'ATM', offset = 0): OptionContract | null {
    const expiry = this.nearestExpiry(timeMs);
    if (!expiry) return null;
    const strikes = [...new Set(this.byExpiry.get(expiry)!.filter(c => c.optionType === optionType).map(c => c.strike))].sort((a, b) => a - b);
    if (!strikes.length) return null;
    let atm = 0;
    for (let k = 1; k < strikes.length; k++) if (Math.abs(strikes[k] - spotPaise) < Math.abs(strikes[atm] - spotPaise)) atm = k;
    const steps = strike === 'ATM' ? 0 : Math.max(1, offset);
    const towardsLower = (optionType === 'CE') === (strike === 'ITM');
    const k = strike === 'ATM' ? atm : towardsLower ? atm - steps : atm + steps;
    if (k < 0 || k >= strikes.length) return null;
    return this.byExpiry.get(expiry)!.find(c => c.optionType === optionType && c.strike === strikes[k]) ?? null;
  }

  /** CE and PE contracts of the nearest expiry on the ATM strike and `n` listed strikes either side (fewer at the list's edge). */
  band(timeMs: number, spotPaise: number, n: number): OptionContract[] {
    const expiry = this.nearestExpiry(timeMs);
    if (!expiry) return [];
    const list = this.byExpiry.get(expiry)!;
    const strikes = [...new Set(list.map(c => c.strike))].sort((a, b) => a - b);
    let atm = 0;
    for (let k = 1; k < strikes.length; k++) if (Math.abs(strikes[k] - spotPaise) < Math.abs(strikes[atm] - spotPaise)) atm = k;
    const keep = new Set(strikes.slice(Math.max(0, atm - n), atm + n + 1));
    return list.filter(c => keep.has(c.strike));
  }
}

export const optionTypeFor = (config: StrategyConfig): 'CE' | 'PE' => config.instrument.trade.optionType ?? (config.direction === 'BULLISH' ? 'CE' : 'PE');

export const usesOptionLeg = (config: StrategyConfig) => config.instrument.trade.segment === 'OPTIONS';

export const toRef = (c: OptionContract): OptionLegRef => ({ instrumentId: c.id, symbol: c.symbol, optionType: c.optionType, expiry: c.expiry, strike: c.strike });

/**
 * Archive premium candles for the nearest `expiries` expiries, `band` strikes either side of ATM, CE and PE.
 * Run regularly (e.g. daily after the close): Sahi drops expired contracts, so this local archive is the only
 * way premium backtests can grow beyond the currently listed contracts.
 */
export async function archiveOptionCandles(rest: SahiRestMarketDataProvider, opts: {
  underlyingId: number; spotPaise: number; size: CandleSize; band: number; expiries: number; fromMs: number; toMs: number;
  sync: (id: number) => Promise<number>; log?: (m: string) => void;
}): Promise<{ contracts: number; candles: number }> {
  const symbol = await underlyingSymbol(opts.underlyingId, rest);
  if (!symbol) throw new Error(`Cannot link instrument #${opts.underlyingId} to an options underlying`);
  const universe = optionUniverse(symbol);
  const today = istDayKey(Date.now());
  const expiries = [...new Set(universe.map(c => c.expiry))].filter(e => e >= today).sort().slice(0, opts.expiries);
  let contracts = 0; let candles = 0;
  for (const expiry of expiries) {
    const strikes = [...new Set(universe.filter(c => c.expiry === expiry).map(c => c.strike))].sort((a, b) => a - b);
    let atm = 0;
    for (let k = 1; k < strikes.length; k++) if (Math.abs(strikes[k] - opts.spotPaise) < Math.abs(strikes[atm] - opts.spotPaise)) atm = k;
    const band = strikes.slice(Math.max(0, atm - opts.band), atm + opts.band + 1);
    const targets = universe.filter(c => c.expiry === expiry && band.includes(c.strike));
    opts.log?.(`${symbol} ${expiry}: ${targets.length} contracts (strikes ${(band[0] / 100).toFixed(0)}–${(band.at(-1)! / 100).toFixed(0)})`);
    for (const c of targets) { candles += await opts.sync(c.id); contracts++; }
  }
  return { contracts, candles };
}
