import { config } from '../config.js';
import type { HistoricalDataProvider, MarketDepthProvider, OptionChainProvider } from '../domain/interfaces.js';
import { SahiAuthService, SahiAuthenticationError } from './SahiAuthService.js';
import { sqliteDb } from '../db/database.js';
import { aggregateMinutes } from './candleAggregation.js';
import { SahiRateLimiter, bucketFor } from './SahiRateLimiter.js';
import type { CandleSize, DepthLevel, MarketQuote, OptionChain, OptionLeg } from '@flow/shared';

/** A non-2xx response from the Sahi REST API; `status` is the upstream HTTP status. */
export class SahiApiError extends SahiAuthenticationError {
  constructor(message: string, public readonly status: number, code?: string) { super(message, code); this.name = 'SahiApiError'; }
}

// Sahi REST payloads are snake_case; the UI and shared types are camelCase. Prices stay in paise.
const nullableNumber = (value: unknown): number | null => value == null ? null : Number(value);

const toDepth = (levels: unknown): DepthLevel[] | undefined => Array.isArray(levels)
  ? levels.map((l: Record<string, any>) => ({ price: Number(l.price), qty: Number(l.qty), numOrders: Number(l.num_orders ?? 0) }))
  : undefined;

function toMarketQuote(q: Record<string, any>): MarketQuote {
  return {
    lastTradePrice: Number(q.last_trade_price ?? 0), lastTradeTime: nullableNumber(q.last_trade_time), lastTradeQty: Number(q.last_trade_qty ?? 0),
    volumeToday: Number(q.volume_today ?? 0), averagePrice: Number(q.average_price ?? 0), openPrice: Number(q.open_price ?? 0),
    highPrice: Number(q.high_price ?? 0), lowPrice: Number(q.low_price ?? 0), prevClosePrice: Number(q.prev_close_price ?? 0),
    dprUpper: Number(q.dpr_upper ?? 0), dprLower: Number(q.dpr_lower ?? 0), yearlyHigh: Number(q.yearly_high ?? 0), yearlyLow: Number(q.yearly_low ?? 0),
    prevOpenInterest: nullableNumber(q.prev_open_interest), openInterest: nullableNumber(q.open_interest),
    totalBuyQty: Number(q.total_buy_qty ?? 0), totalSellQty: Number(q.total_sell_qty ?? 0),
    bestBuys: toDepth(q.best_buys), bestSells: toDepth(q.best_sells)
  };
}

/** Upserts candle rows `[ts, o, h, l, c, v(, oi)]` in one transaction. */
function storeCandles(instrumentId: number, size: CandleSize, rows: unknown[]) {
  const insert = sqliteDb.prepare(`INSERT INTO candles (instrument_id, size, timestamp, open, high, low, close, volume, open_interest, received_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(instrument_id, size, timestamp) DO UPDATE SET open=excluded.open, high=excluded.high, low=excluded.low, close=excluded.close,
      volume=excluded.volume, open_interest=COALESCE(excluded.open_interest, candles.open_interest), received_at=excluded.received_at`);
  const now = Date.now();
  sqliteDb.transaction(() => {
    for (const candle of rows) {
      const v = candle as number[];
      if (Array.isArray(v) && v.length >= 6) insert.run(instrumentId, size, v[0], v[1], v[2], v[3], v[4], v[5], v.length > 6 ? v[6] : null, now);
    }
  })();
}

function toOptionLeg(leg: Record<string, any> | null | undefined): OptionLeg | null {
  if (!leg) return null;
  const g = leg.greeks as Record<string, unknown> | null | undefined;
  return {
    instrumentId: Number(leg.instrument_id), lastTradePrice: Number(leg.last_trade_price ?? 0), lastTradeTime: nullableNumber(leg.last_trade_time),
    averagePrice: Number(leg.average_price ?? 0), volumeToday: Number(leg.volume_today ?? 0),
    openInterest: nullableNumber(leg.open_interest), prevOpenInterest: nullableNumber(leg.prev_open_interest),
    prevClosePrice: Number(leg.prev_close_price ?? 0),
    topBidPrice: nullableNumber(leg.top_bid_price), topBidQty: nullableNumber(leg.top_bid_qty),
    topAskPrice: nullableNumber(leg.top_ask_price), topAskQty: nullableNumber(leg.top_ask_qty),
    impliedVolatility: nullableNumber(leg.implied_volatility),
    // UNVERIFIED: Greeks field names; Sahi returned greeks=null in every response observed so far.
    greeks: g ? { delta: Number(g.delta), gamma: Number(g.gamma), theta: Number(g.theta), vega: Number(g.vega) } : null
  };
}

/** Sahi's SDK retries a 429 once when Retry-After is at most this long; we do the same. */
const MAX_INLINE_RETRY_S = 5;

export class SahiRestMarketDataProvider implements OptionChainProvider, HistoricalDataProvider, MarketDepthProvider {
  constructor(private auth: SahiAuthService, private limiter = new SahiRateLimiter()) {}

  private async request(path: string): Promise<Response> {
    await this.limiter.acquire(bucketFor(path));
    const token = await this.auth.getToken();
    return fetch(`${config.SAHI_API_BASE_URL}${path}`, { headers: { Authorization: `Bearer ${token.accessToken}` } });
  }

  private async json(path: string, retried = false): Promise<any> {
    const response = await this.request(path);
    const payload = await response.json().catch(() => ({}));
    if (response.status === 401) this.auth.invalidate();
    if (response.status === 429) {
      const retryAfter = Number(response.headers.get('retry-after'));
      const waitS = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : MAX_INLINE_RETRY_S;
      this.limiter.penalize(bucketFor(path), waitS * 1000);
      if (!retried && waitS <= MAX_INLINE_RETRY_S) return this.json(path, true);
    }
    if (!response.ok) throw new SahiApiError(payload.message ?? `Sahi market-data request failed (${response.status})`, response.status, payload.code);
    return payload;
  }

  async getQuotes(instrumentIds: number[]): Promise<Record<string, MarketQuote>> {
    if (!instrumentIds.length || instrumentIds.length > 100) throw new Error('Quotes require between 1 and 100 instrument IDs');
    const params = instrumentIds.map(id => `i=${encodeURIComponent(id)}`).join('&');
    const result = await this.json(`/v1/marketdata/quotes?${params}`);
    const quotes: Record<string, MarketQuote> = {};
    for (const [id, raw] of Object.entries(result.data ?? {})) quotes[id] = toMarketQuote(raw as Record<string, any>);
    return quotes;
  }

  async getExpiries(underlyingId: number): Promise<string[]> {
    const result = await this.json(`/v1/marketdata/optionchain/expiries?underlying_id=${underlyingId}`);
    return Array.isArray(result.expiries) ? result.expiries : [];
  }

  async getOptionChain(underlyingId: number, expiry?: string): Promise<OptionChain> {
    const params = new URLSearchParams({ underlying_id: String(underlyingId) });
    if (expiry) params.set('expiry', expiry);
    const result = await this.json(`/v1/marketdata/optionchain?${params.toString()}`);
    // Raw chains are no longer stored (user decision 2026-12-20): nothing read them, and at ~150 KB per fetch
    // they grew the DB by ~110 MB a day. Historical OI/IV comes from the Dhan 1-minute dataset instead.
    return {
      underlyingId: Number(result.underlying_id ?? underlyingId),
      expiry: String(result.expiry ?? expiry ?? ''),
      lastPrice: nullableNumber(result.last_price),
      strikes: (Array.isArray(result.strikes) ? result.strikes : []).map((s: Record<string, any>) => ({
        strike: Number(s.strike), ce: toOptionLeg(s.ce), pe: toOptionLeg(s.pe)
      }))
    };
  }

  async getCandles(instrumentId: number, size: CandleSize, from: number, to: number, includePartial = false, includeOi = false) {
    // 2m is not a Sahi size: it is derived here from real 1m candles (see candleAggregation.ts). Sahi's has_more paging applies to the 1m rows.
    const apiSize = size === '2m' ? '1m' : size;
    const params = new URLSearchParams({ instrument_id: String(instrumentId), size: apiSize, from: String(from), to: String(to), include_partial: String(includePartial), oi: String(includeOi) });
    const result = await this.json(`/v1/marketdata/candles?${params.toString()}`);
    if (size === '2m') result.candles = aggregateMinutes(result.candles ?? [], 2, includePartial);
    storeCandles(instrumentId, size, result.candles ?? []);
    return { instrumentId: result.instrument_id ?? instrumentId, size, candles: result.candles ?? [], hasMore: Boolean(result.has_more) };
  }

  /**
   * Every candle in [from, to], following Sahi's paging (at most 2500 candles per response, newest page first,
   * `has_more` → request older pages) up to `maxPages`. One page of 1m candles is only ~7 trading days, so chart
   * ranges of 1m/2m/3m need this. 2m is aggregated once after all 1m pages are merged, so no window is split
   * at a page boundary. `hasMore` stays true when the page cap stopped the walk before `from`.
   */
  async getCandleRange(instrumentId: number, size: CandleSize, from: number, to: number, includePartial = false, includeOi = false, maxPages = 8) {
    const pageSize: CandleSize = size === '2m' ? '1m' : size;
    const rows = new Map<number, number[]>();
    let pageTo = to;
    let hasMore = false;
    for (let page = 0; page < maxPages; page++) {
      const result = await this.getCandles(instrumentId, pageSize, from, pageTo, includePartial, includeOi);
      const got = (result.candles as number[][]).filter(row => Array.isArray(row) && row.length >= 6);
      for (const row of got) rows.set(Number(row[0]), row);
      hasMore = result.hasMore;
      if (!hasMore || got.length === 0) break;
      const oldest = got.reduce((min, row) => Math.min(min, Number(row[0])), Number.POSITIVE_INFINITY);
      if (!Number.isFinite(oldest) || oldest <= from) { hasMore = false; break; }
      pageTo = oldest - 1;
    }
    let candles = [...rows.values()].sort((a, b) => Number(a[0]) - Number(b[0]));
    if (size === '2m') { candles = aggregateMinutes(candles, 2, includePartial); storeCandles(instrumentId, size, candles); }
    return { instrumentId, size, candles, hasMore };
  }

  async getAllCandles(instrumentId: number, size: CandleSize, to: number, includePartial = false, includeOi = false) {
    const all: number[][] = [];
    let pageTo = to;
    let pageCount = 0;

    while (pageCount < 20) {
      const page = await this.getCandles(instrumentId, size, 0, pageTo, includePartial, includeOi);
      const rows = (page.candles as number[][]).filter(row => Array.isArray(row) && row.length >= 6);
      all.push(...rows);
      pageCount++;
      if (!page.hasMore || rows.length === 0) break;
      const oldest = rows.reduce((min, row) => Math.min(min, Number(row[0])), Number.POSITIVE_INFINITY);
      if (!Number.isFinite(oldest) || oldest <= 0) break;
      pageTo = oldest - 1;
    }

    const byTimestamp = new Map<number, number[]>();
    for (const row of all) byTimestamp.set(Number(row[0]), row);
    const candles = [...byTimestamp.values()].sort((a, b) => Number(a[0]) - Number(b[0]));
    return { instrumentId, size, candles, hasMore: false };
  }
}
