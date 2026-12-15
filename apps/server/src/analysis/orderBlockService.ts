import { ORDER_BLOCK_SIZES, istTimeOnDay, type CandleSize, type OrderBlockResponse, type OrderBlockSize, type OrderBlockZone, type StructureBreakMarker } from '@flow/shared';
import { sqliteDb } from '../db/database.js';
import type { SahiRestMarketDataProvider } from '../infrastructure/SahiRestMarketDataProvider.js';
import type { SettingsStore } from '../settings/settings.js';
import { CANDLE_MS } from '../strategy/engine.js';
import { orderBlocks, zoneState, type Bar, type StructureOptions } from './structure.js';

const CACHE_MS = 60_000;

/**
 * Order blocks for a chart: the chart's timeframe (if 5m/15m/1h) plus every higher one. Uses CLOSED Sahi candles only.
 * Each zone is stored the first time it is detected and never rewritten (no repaint); only its tested / broken
 * times are filled in once they happen.
 */
export class OrderBlockService {
  private cache = new Map<string, { at: number; bars: Bar[] }>();

  constructor(private deps: { rest: SahiRestMarketDataProvider; settings: SettingsStore }) {}

  async forChart(instrumentId: number, chartSize: CandleSize, now = Date.now()): Promise<OrderBlockResponse> {
    const sizes = chartSize === '1d' ? [] : ORDER_BLOCK_SIZES.filter(s => CANDLE_MS[s] >= CANDLE_MS[chartSize]);
    const s = this.deps.settings.get().orderBlocks;
    const zones: OrderBlockZone[] = [];
    const breakMarkers: StructureBreakMarker[] = [];
    const lastClosed: OrderBlockResponse['lastClosed'] = {};
    for (const size of sizes) {
      const opts: StructureOptions = { pivotLeft: s.pivotLeft, pivotRight: s.pivotRight, atrPeriod: s.atrPeriod, minMoveAtr: s.minMoveAtr, maxObLookback: s.maxObLookback, intervalMs: CANDLE_MS[size] };
      const bars = await this.closedBars(instrumentId, size, now);
      lastClosed[size] = bars.length ? bars[bars.length - 1].closeTime : null;
      if (!bars.length) continue;
      const result = orderBlocks(bars, opts);
      const params = paramsKey(opts);
      this.persist(instrumentId, size, params, result.blocks, now);
      zones.push(...this.stored(instrumentId, size, params, bars[0].timestamp, now));
      if (size === chartSize) {
        breakMarkers.push(...result.breaks.map(b => ({ size, side: b.side, time: b.time, price: b.close, swingPrice: b.swing.price })));
      }
    }
    return {
      instrumentId, chartSize, sizes, zones, breaks: breakMarkers, asOf: now, lastClosed,
      note: chartSize === '1d' ? 'Order blocks are computed on 5m, 15m and 1h charts.' : null
    };
  }

  /** Closed candles only: Sahi returns open times, so a candle is closed once open + interval ≤ now. */
  private async closedBars(instrumentId: number, size: OrderBlockSize, now: number): Promise<Bar[]> {
    const key = `${instrumentId}:${size}`;
    const hit = this.cache.get(key);
    if (hit && now - hit.at < CACHE_MS) return hit.bars;
    const s = this.deps.settings.get().orderBlocks;
    const days = size === '5m' ? s.lookbackDays5m : size === '15m' ? s.lookbackDays15m : s.lookbackDays1h;
    const page = await this.deps.rest.getCandles(instrumentId, size, now - days * 86_400_000, now, false, false);
    const bars = (page.candles as number[][])
      .map(r => ({ timestamp: Number(r[0]), open: Number(r[1]), high: Number(r[2]), low: Number(r[3]), close: Number(r[4]), closeTime: candleClose(Number(r[0]), size) }))
      .filter(b => Number.isFinite(b.close) && b.closeTime <= now)
      .sort((a, b) => a.timestamp - b.timestamp);
    this.cache.set(key, { at: now, bars });
    return bars;
  }

  private persist(instrumentId: number, size: OrderBlockSize, params: string, blocks: ReturnType<typeof orderBlocks>['blocks'], now: number): void {
    const insert = sqliteDb.prepare(`INSERT OR IGNORE INTO order_blocks
      (instrument_id, size, side, ob_time, params, top, bottom, bos_time, confirmed_at, swing_price, move_atr, tested_at, broken_at, first_seen_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    const events = sqliteDb.prepare(`UPDATE order_blocks SET tested_at = COALESCE(tested_at, ?), broken_at = COALESCE(broken_at, ?)
      WHERE instrument_id=? AND size=? AND side=? AND ob_time=? AND params=?`);
    sqliteDb.transaction(() => {
      for (const b of blocks) {
        insert.run(instrumentId, size, b.side, b.obTime, params, b.top, b.bottom, b.bosTime, b.confirmedAt, b.swingPrice, b.moveAtr, b.testedAt, b.brokenAt, now);
        if (b.testedAt != null || b.brokenAt != null) events.run(b.testedAt, b.brokenAt, instrumentId, size, b.side, b.obTime, params);
      }
    })();
  }

  private stored(instrumentId: number, size: OrderBlockSize, params: string, fromTime: number, now: number): OrderBlockZone[] {
    const rows = sqliteDb.prepare(`SELECT side, ob_time AS obTime, top, bottom, bos_time AS bosTime, confirmed_at AS confirmedAt, swing_price AS swingPrice,
      move_atr AS moveAtr, tested_at AS testedAt, broken_at AS brokenAt FROM order_blocks
      WHERE instrument_id=? AND size=? AND params=? AND ob_time>=? AND confirmed_at<=? ORDER BY ob_time`).all(instrumentId, size, params, fromTime, now) as Omit<OrderBlockZone, 'id' | 'size' | 'state'>[];
    return rows.map(r => ({ ...r, id: `${size}:${r.side}:${r.obTime}`, size, state: zoneState(r, now)! }));
  }
}

/** Intraday candles end at the session close at the latest (Sahi's 15:15 1h candle closes at 15:30, not 16:15). */
export function candleClose(openTime: number, size: OrderBlockSize): number {
  return Math.min(openTime + CANDLE_MS[size], istTimeOnDay(openTime, '15:30'));
}

const paramsKey =(o: StructureOptions) => `p${o.pivotLeft}/${o.pivotRight}-atr${o.atrPeriod}x${o.minMoveAtr}-lb${o.maxObLookback}`;
