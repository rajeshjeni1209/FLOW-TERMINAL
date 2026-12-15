import { istDayKey, type HeatmapSnapshot, type HeatmapStock } from '@flow/shared';
import { sqliteDb } from '../db/database.js';
import type { SahiRestMarketDataProvider } from '../infrastructure/SahiRestMarketDataProvider.js';
import { retryRateLimited } from '../infrastructure/SahiRateLimiter.js';
import type { MarketFlowService } from '../marketflow/service.js';
import { pctChangeBp } from '../marketflow/analytics.js';
import type { SettingsStore } from '../settings/settings.js';
import { averageDailyVolume, tradedValueRupees, volumeRatio } from './analytics.js';

const CHECK_MS = 60_000;

/**
 * Market heatmap: live values come from Market Flow's stream state (no extra Sahi calls); the average daily volume
 * per stock is computed once per IST day from Sahi daily candles (background priority, paced) and stored.
 */
export class HeatmapService {
  private averages = new Map<number, number>();
  private state: HeatmapSnapshot['volumeAverage'] = { days: 0, ready: 0, total: 0, running: false, computedFor: null, error: null };
  private timer?: NodeJS.Timeout;

  constructor(private deps: {
    rest: SahiRestMarketDataProvider; marketFlow: MarketFlowService; settings: SettingsStore;
    log: (msg: string, extra?: Record<string, unknown>) => void;
  }) {}

  start(): void {
    this.timer = setInterval(() => { void this.ensureAverages(); }, CHECK_MS);
    this.timer.unref();
    void this.ensureAverages();
  }

  stop(): void { if (this.timer) clearInterval(this.timer); }

  snapshot(now = Date.now()): HeatmapSnapshot {
    const stocks: HeatmapStock[] = [];
    let lastTradeAt: number | null = null;
    for (const { stock, state: s } of this.deps.marketFlow.liveStocks()) {
      if (s.tradeTime != null && (lastTradeAt == null || s.tradeTime > lastTradeAt)) lastTradeAt = s.tradeTime;
      const avgVolume = this.averages.get(stock.id) ?? null;
      stocks.push({
        id: stock.id, symbol: stock.symbol, sector: stock.sector,
        pctBp: pctChangeBp(s.ltp, s.prevClose),
        tradedValue: tradedValueRupees(s.volume, s.vwap),
        volume: s.volume, avgVolume, volumeRatio: volumeRatio(s.volume, avgVolume),
        oiChangeBp: pctChangeBp(s.futOi, s.futPrevOi),
        lastTradeTime: s.tradeTime
      });
    }
    return {
      asOf: now, lastTradeAt, tradeDate: lastTradeAt == null ? null : istDayKey(lastTradeAt),
      sizeBasis: 'TRADED_VALUE', stocks, volumeAverage: { ...this.state }
    };
  }

  /** Loads today's stored averages; computes the missing ones from Sahi daily candles. Safe to call repeatedly. */
  async ensureAverages(now = Date.now()): Promise<void> {
    if (this.state.running) return;
    const universe = this.deps.marketFlow.getUniverse();
    if (!universe.length) return;
    const today = istDayKey(now);
    const days = this.deps.settings.get().heatmap.volumeAvgDays;
    if (this.state.computedFor === today && this.state.days === days && this.state.ready + this.missingCount(universe.length) >= universe.length && !this.state.error) return;

    const stored = sqliteDb.prepare(`SELECT instrument_id AS id, avg_volume AS avg FROM volume_averages WHERE trade_date=? AND days=?`).all(today, days) as { id: number; avg: number | null }[];
    const known = new Map(stored.map(r => [r.id, r.avg]));
    this.averages = new Map(stored.filter(r => r.avg != null).map(r => [r.id, r.avg!]));
    const todo = universe.filter(u => !known.has(u.id));
    this.state = { days, ready: this.averages.size, total: universe.length, running: todo.length > 0, computedFor: today, error: null };
    if (!todo.length) return;

    const insert = sqliteDb.prepare(`INSERT OR REPLACE INTO volume_averages(instrument_id, trade_date, days, avg_volume, used_days, computed_at) VALUES (?,?,?,?,?,?)`);
    // Enough calendar days to cover `days` sessions plus weekends and holidays.
    const from = now - Math.ceil(days * 7 / 5 + 15) * 86_400_000;
    try {
      for (const u of todo) {
        const page = await retryRateLimited(() => this.deps.rest.getCandles(u.id, '1d', from, now, false, false),
          ms => this.deps.log('Heatmap volume averages: Sahi rate limit, waiting', { ms }));
        const result = averageDailyVolume(page.candles as number[][], today, days, istDayKey);
        insert.run(u.id, today, days, result?.avg ?? null, result?.used ?? 0, Date.now());
        if (result) { this.averages.set(u.id, result.avg); this.state.ready++; }
      }
    } catch (error) {
      this.state.error = String((error as Error).message ?? error);
      this.deps.log('Heatmap volume averages stopped', { error: this.state.error });
    } finally {
      this.state.running = false;
    }
  }

  /** Stocks whose average is stored as unavailable (too little history) — counted as done. */
  private missingCount(total: number): number {
    if (!this.state.computedFor) return 0;
    const row = sqliteDb.prepare(`SELECT COUNT(*) AS n FROM volume_averages WHERE trade_date=? AND days=? AND avg_volume IS NULL`).get(this.state.computedFor, this.state.days) as { n: number };
    return Math.min(row.n, total);
  }
}
