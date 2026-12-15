import { istTimeOnDay, type Candle, type CandleSize } from '@flow/shared';
import { sqliteDb } from '../db/database.js';
import type { SahiRestMarketDataProvider } from '../infrastructure/SahiRestMarketDataProvider.js';

/**
 * Sahi's request rate limit is not documented. Observed 2026-12-15: HTTP 429 RATE_LIMITED after ~55 candle
 * requests at ~1.5 req/s. Pace at ~1 req/s and back off on 429.
 */
const REQUEST_GAP_MS = 1100;
const RETRY_DELAYS_MS = [5_000, 15_000, 30_000, 60_000];
const MAX_PAGES = 400;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** Transient network failure (DNS / connect timeout / reset) — safe to retry for READ requests like candles. */
const isNetworkError = (error: unknown) => error instanceof TypeError && /fetch failed/i.test(String(error));

async function withRateLimitRetry<T>(task: () => Promise<T>, onRetry?: (delayMs: number) => void): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await task(); } catch (error) {
      const status = (error as { status?: number }).status;
      if ((status !== 429 && !isNetworkError(error)) || attempt >= RETRY_DELAYS_MS.length) throw error;
      onRetry?.(RETRY_DELAYS_MS[attempt]);
      await sleep(RETRY_DELAYS_MS[attempt]);
    }
  }
}

/** Epoch ms of 00:00 IST on a "YYYY-MM-DD" date. */
export const istDayStart = (date: string) => istTimeOnDay(Date.parse(`${date}T12:00:00Z`), '00:00');

/** Last fully completed IST date (yesterday) — backtests never include today's unfinished session. */
export function lastCompletedDay(now = Date.now()): string {
  return new Date(istTimeOnDay(now, '00:00') - 1 + 19_800_000).toISOString().slice(0, 10);
}

/**
 * Downloads [fromMs, toMs] from Sahi into the local candles table (upsert — final values win), paging
 * backwards through 2500-candle pages via has_more as documented. Returns candles received.
 */
export async function syncCandles(rest: SahiRestMarketDataProvider, instrumentId: number, size: CandleSize, fromMs: number, toMs: number, oi = false,
  onPage?: (received: number, oldest: number | null) => void): Promise<number> {
  let to = toMs; let received = 0;
  for (let page = 0; page < MAX_PAGES; page++) {
    const result = await withRateLimitRetry(() => rest.getCandles(instrumentId, size, fromMs, to, false, oi), d => console.warn(`Sahi rate limit (429) — retrying in ${d / 1000} s`));
    const rows = (result.candles as number[][]).filter(r => Array.isArray(r) && r.length >= 6);
    received += rows.length;
    const oldest = rows.length ? Math.min(...rows.map(r => r[0])) : null;
    onPage?.(received, oldest);
    if (!result.hasMore || oldest == null || oldest <= fromMs) break;
    to = oldest - 1;
    await sleep(REQUEST_GAP_MS);
  }
  return received;
}

/** Cached candles in [fromMs, toMs], ascending. */
export function loadCandles(instrumentId: number, size: CandleSize, fromMs: number, toMs: number): Candle[] {
  return (sqliteDb.prepare(`SELECT timestamp, open, high, low, close, volume, open_interest AS openInterest FROM candles
    WHERE instrument_id=? AND size=? AND timestamp BETWEEN ? AND ? ORDER BY timestamp`).all(instrumentId, size, fromMs, toMs) as (Candle & { openInterest: number | null })[])
    .map(c => ({ ...c, openInterest: c.openInterest ?? undefined }));
}
