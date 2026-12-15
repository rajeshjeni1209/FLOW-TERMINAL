import { istDayKey, istMinutes, isRegularSession, istTimeOnDay, type LiveTick, type MarketFlowDay, type MarketFlowFrame, type MarketFlowStatus, type MarketFlowStock, type OiCode } from '@flow/shared';
import { sqliteDb } from '../db/database.js';
import type { Gateway } from '../api/Gateway.js';
import type { SahiMarketDataProvider } from '../infrastructure/SahiMarketDataProvider.js';
import type { SahiRestMarketDataProvider } from '../infrastructure/SahiRestMarketDataProvider.js';
import { retryRateLimited } from '../infrastructure/SahiRateLimiter.js';
import type { SettingsStore } from '../settings/settings.js';
import { buildFrames, rowValues, rowsFromCandles, type FlowRow } from './analytics.js';
import { refreshSectorsIfStale, sectorMap, sectorsInfo, sectorsSource } from './sectors.js';

const SESSION_OPEN = '09:15';
const SESSION_CLOSE = '15:30';
const PUBLISH_MS = 5_000;
const QUOTE_BATCH = 100;

/** Latest real values per universe stock (cash + near-month future). `vwap` = Sahi `average_price` (day VWAP, paise). */
export interface LiveState {
  ltp: number | null; prevClose: number | null; volume: number | null; vwap: number | null; tradeTime: number | null;
  futLtp: number | null; futPrevClose: number | null; futOi: number | null; futPrevOi: number | null; futTradeTime: number | null;
}
const emptyState = (): LiveState => ({ ltp: null, prevClose: null, volume: null, vwap: null, tradeTime: null, futLtp: null, futPrevClose: null, futOi: null, futPrevOi: null, futTradeTime: null });

/** NSE F&O stock universe: cash stocks that have an unexpired stock future, with the near-month future. From the scrip master only. */
export function loadUniverse(today: string, sectors: Map<string, string>): MarketFlowStock[] {
  const rows = sqliteDb.prepare(`
    WITH fut AS (
      SELECT id, underlying_symbol AS sym,
        substr(expiry_date,7,4)||'-'||substr(expiry_date,4,2)||'-'||substr(expiry_date,1,2) AS exp
      FROM instruments WHERE instrument_type='FUTSTK' AND exchange='NSE'
    ), live AS (SELECT * FROM fut WHERE exp >= ?)
    SELECT s.id, s.symbol,
      (SELECT l.id FROM live l WHERE l.sym=s.symbol ORDER BY l.exp, l.id LIMIT 1) AS futureId
    FROM instruments s
    WHERE s.exchange='NSE' AND s.instrument_type='STK' AND s.symbol IN (SELECT sym FROM live)
    ORDER BY s.symbol`).all(today) as { id: number; symbol: string; futureId: number | null }[];
  return rows.map(r => ({ id: r.id, symbol: r.symbol, futureId: r.futureId, sector: sectors.get(r.symbol) ?? null }));
}

export class MarketFlowService {
  private universe: MarketFlowStock[] = [];
  private cashIndex = new Map<number, number>();
  private futIndex = new Map<number, number>();
  private live: LiveState[] = [];
  private currentMinute = 0;
  private lastSnapshotAt: number | null = null;
  private dirty = false;
  private timers: NodeJS.Timeout[] = [];
  private backfill: MarketFlowStatus['backfill'] = { running: false, done: 0, total: 0, error: null, finishedAt: null };
  private universeDay = '';

  constructor(private deps: {
    rest: SahiRestMarketDataProvider; stream: SahiMarketDataProvider; gateway: Gateway; settings: SettingsStore;
    log: (msg: string, extra?: Record<string, unknown>) => void;
  }) {}

  async start(): Promise<void> {
    await refreshSectorsIfStale().then(r => r && this.deps.log('Sector list loaded', r))
      .catch(e => this.deps.log('Sector list download failed; sector filter shows "Not available"', { error: String(e) }));
    await this.ensureUniverse();
    this.timers.push(setInterval(() => { void this.everySecond(); }, 1000));
    this.timers.push(setInterval(() => this.publish(), PUBLISH_MS));
    for (const t of this.timers) t.unref();
    void this.seedQuotes().then(() => this.backfillToday()).catch(e => this.deps.log('Market Flow start-up load failed', { error: String(e) }));
  }

  stop(): void { for (const t of this.timers) clearInterval(t); }

  /** True for instruments the stream carries only for Market Flow (cash or near-month future of a universe stock). */
  handles(instrumentId: number): boolean { return this.cashIndex.has(instrumentId) || this.futIndex.has(instrumentId); }

  onTick(tick: LiveTick): void {
    const cash = this.cashIndex.get(tick.instrumentId);
    const fut = this.futIndex.get(tick.instrumentId);
    if (cash === undefined && fut === undefined) return;
    const q = tick.quote;
    if (cash !== undefined) {
      const s = this.live[cash];
      s.ltp = tick.lastTradePricePaise || s.ltp;
      s.tradeTime = tick.lastTradeTime ?? s.tradeTime;
      if (q) { s.prevClose = q.prevClosePrice || s.prevClose; s.volume = q.volumeToday; s.vwap = q.averagePrice || s.vwap; }
    }
    if (fut !== undefined) {
      const s = this.live[fut];
      s.futLtp = tick.lastTradePricePaise || s.futLtp;
      s.futTradeTime = tick.lastTradeTime ?? s.futTradeTime;
      if (q) { s.futPrevClose = q.prevClosePrice || s.futPrevClose; s.futOi = q.openInterest ?? s.futOi; s.futPrevOi = q.prevOpenInterest ?? s.futPrevOi; }
    }
    this.dirty = true;
  }

  status(): MarketFlowStatus {
    const info = sectorsInfo();
    return {
      universeSize: this.universe.length,
      sectorsSource: info.count ? sectorsSource() : null,
      sectorsFetchedAt: info.fetchedAt,
      sectorsMissing: this.universe.filter(u => !u.sector).map(u => u.symbol),
      lastSnapshotAt: this.lastSnapshotAt,
      lastTradeAt: this.lastTradeAt(),
      backfill: { ...this.backfill }
    };
  }

  days(): string[] {
    return (sqliteDb.prepare(`SELECT DISTINCT trade_date AS d FROM market_flow_snapshots ORDER BY d DESC LIMIT 60`).all() as { d: string }[]).map(r => r.d);
  }

  /** Stored minute frames for a day, built with the current settings. */
  day(date: string): MarketFlowDay {
    const rows = sqliteDb.prepare(`SELECT instrument_id AS instrumentId, minute, ltp, prev_close AS prevClose, volume, fut_ltp AS futLtp,
      fut_prev_close AS futPrevClose, fut_oi AS futOi, fut_prev_oi AS futPrevOi FROM market_flow_snapshots WHERE trade_date=? ORDER BY minute`).all(date) as FlowRow[];
    const sources = sqliteDb.prepare(`SELECT SUM(source='LIVE') AS live, SUM(source='BACKFILL') AS backfill FROM market_flow_snapshots WHERE trade_date=?`).get(date) as { live: number | null; backfill: number | null };
    const present = new Set(rows.map(r => r.instrumentId));
    // The full current universe in its live order (so live frames line up by index), then stocks seen that day but no longer listed.
    const known = this.universe;
    const extra = [...present].filter(id => !this.cashIndex.has(id));
    const sectors = sectorMap();
    const extraStocks = extra.length ? (sqliteDb.prepare(`SELECT id, symbol FROM instruments WHERE id IN (${extra.map(() => '?').join(',')})`).all(...extra) as { id: number; symbol: string }[])
      .map(r => ({ id: r.id, symbol: r.symbol, sector: sectors.get(r.symbol) ?? null, futureId: null })) : [];
    const universe = [...known, ...extraStocks];
    return {
      date, universe,
      frames: buildFrames(universe.map(u => u.id), rows, this.deps.settings.get().marketFlow),
      sources: { live: sources.live ?? 0, backfill: sources.backfill ?? 0 }
    };
  }

  /** Current state as a frame (today's trades only); null outside a trading day. */
  liveFrame(now = Date.now()): MarketFlowFrame | null {
    const today = istDayKey(now);
    const s = this.deps.settings.get().marketFlow;
    let any = false;
    const pct: (number | null)[] = [];
    const oi: (OiCode | null)[] = [];
    for (const st of this.live) {
      const usable = st.ltp != null && st.tradeTime != null && istDayKey(st.tradeTime) === today;
      const v = usable ? rowValues({ ltp: st.ltp!, prevClose: st.prevClose, futLtp: st.futLtp, futPrevClose: st.futPrevClose, futOi: st.futOi, futPrevOi: st.futPrevOi }, s) : { pct: null, oi: null };
      if (usable) any = true;
      pct.push(v.pct);
      oi.push(v.oi);
    }
    return any ? { t: Math.floor(now / 60_000) * 60_000, pct, oi } : null;
  }

  /** Re-runs the backfill for today (fills only minutes that have no row yet). */
  async runBackfill(): Promise<void> {
    if (this.backfill.running) return;
    await this.seedQuotes();
    await this.backfillToday();
  }

  getUniverse(): MarketFlowStock[] { return this.universe; }

  /** Universe with a copy of each stock's latest live state (same order). Used by the heatmap. */
  liveStocks(): { stock: MarketFlowStock; state: LiveState }[] {
    return this.universe.map((stock, i) => ({ stock, state: { ...this.live[i] } }));
  }

  private lastTradeAt(): number | null {
    let max: number | null = null;
    for (const s of this.live) if (s.tradeTime != null && (max == null || s.tradeTime > max)) max = s.tradeTime;
    return max;
  }

  private async ensureUniverse(now = Date.now()): Promise<void> {
    const today = istDayKey(now);
    if (this.universeDay === today && this.universe.length) return;
    const next = loadUniverse(today, sectorMap());
    if (!next.length) { this.deps.log('Market Flow: universe empty (scrip master not imported yet); will retry'); return; }
    const previousIds = [...this.cashIndex.keys(), ...this.futIndex.keys()];
    this.universe = next;
    this.cashIndex = new Map(next.map((u, i) => [u.id, i]));
    this.futIndex = new Map(next.filter(u => u.futureId != null).map(u => [u.futureId!, this.cashIndex.get(u.id)!]));
    this.live = next.map(emptyState);
    this.universeDay = today;
    const ids = [...this.cashIndex.keys(), ...this.futIndex.keys()];
    const dropped = previousIds.filter(id => !this.handles(id));
    if (dropped.length) await this.deps.stream.unpin(dropped);
    await this.deps.stream.pin(ids, 'QUOTE');
    this.deps.log('Market Flow universe loaded', { stocks: next.length, futures: this.futIndex.size, streamIds: ids.length });
  }

  private async everySecond(now = Date.now()): Promise<void> {
    if (this.universeDay !== istDayKey(now) || !this.universe.length) await this.ensureUniverse(now);
    const minute = Math.floor(now / 60_000) * 60_000;
    if (this.currentMinute && minute > this.currentMinute) this.snapshot(this.currentMinute);
    this.currentMinute = minute;
  }

  /** Stores the state at the end of `minute` for every stock that traded today. One transaction per minute. */
  private snapshot(minute: number): void {
    if (!isRegularSession(minute)) return;
    const date = istDayKey(minute);
    const insert = sqliteDb.prepare(`INSERT OR REPLACE INTO market_flow_snapshots
      (trade_date, minute, instrument_id, ltp, prev_close, volume, fut_ltp, fut_prev_close, fut_oi, fut_prev_oi, source)
      VALUES (?,?,?,?,?,?,?,?,?,?,'LIVE')`);
    let count = 0;
    sqliteDb.transaction(() => {
      this.live.forEach((s, i) => {
        if (s.ltp == null || s.tradeTime == null || istDayKey(s.tradeTime) !== date) return;
        const futToday = s.futTradeTime != null && istDayKey(s.futTradeTime) === date;
        insert.run(date, minute, this.universe[i].id, s.ltp, s.prevClose, s.volume,
          futToday ? s.futLtp : null, s.futPrevClose, futToday ? s.futOi : null, s.futPrevOi);
        count++;
      });
    })();
    if (count) this.lastSnapshotAt = Date.now();
  }

  private publish(): void {
    if (!this.dirty) return;
    this.dirty = false;
    const frame = this.liveFrame();
    if (frame) this.deps.gateway.publishMarketFlow(frame, this.lastTradeAt());
  }

  /** Previous close, futures previous close/OI and the latest state from REST quotes (100 per request, paced, background). */
  private async seedQuotes(): Promise<void> {
    const ids = [...this.cashIndex.keys(), ...this.futIndex.keys()];
    for (let i = 0; i < ids.length; i += QUOTE_BATCH) {
      const quotes = await retryRateLimited(() => this.deps.rest.getQuotes(ids.slice(i, i + QUOTE_BATCH)));
      for (const [id, q] of Object.entries(quotes)) {
        this.onTick({ instrumentId: Number(id), exchangeSegment: 0, instrumentType: 0, lastTradePricePaise: q.lastTradePrice, lastTradeTime: q.lastTradeTime, receivedAt: Date.now(), stale: true, quote: q });
      }
    }
  }

  /** Fills today's missing minutes from Sahi 1-minute candles (cash + near-month future with OI). Live rows are never overwritten. */
  private async backfillToday(now = Date.now()): Promise<void> {
    const open = istTimeOnDay(now, SESSION_OPEN);
    const close = istTimeOnDay(now, SESSION_CLOSE);
    const day = new Date(now + 5.5 * 3600_000).getUTCDay();
    if (day === 0 || day === 6 || istMinutes(now) < 9 * 60 + 16) return;
    const date = istDayKey(now);
    const end = Math.min(Math.floor(now / 60_000) * 60_000, close);
    const expected = Math.round((end - open) / 60_000);
    const counts = new Map((sqliteDb.prepare(`SELECT instrument_id AS id, COUNT(*) AS n, MIN(minute) AS first FROM market_flow_snapshots WHERE trade_date=? GROUP BY instrument_id`).all(date) as { id: number; n: number; first: number }[])
      .map(r => [r.id, r]));
    const todo = this.universe.map((u, i) => ({ u, i })).filter(({ u }) => (counts.get(u.id)?.n ?? 0) < expected - 1);
    this.backfill = { running: true, done: 0, total: todo.length, error: null, finishedAt: null };
    const insert = sqliteDb.prepare(`INSERT OR IGNORE INTO market_flow_snapshots
      (trade_date, minute, instrument_id, ltp, prev_close, volume, fut_ltp, fut_prev_close, fut_oi, fut_prev_oi, source)
      VALUES (?,?,?,?,?,?,?,?,?,?,'BACKFILL')`);
    try {
      for (const { u, i } of todo) {
        const s = this.live[i];
        const wait = (ms: number) => this.deps.log('Market Flow backfill: Sahi rate limit, waiting', { ms });
        const cash = await retryRateLimited(() => this.deps.rest.getCandles(u.id, '1m', open, end, false, false), wait);
        const fut = u.futureId != null ? await retryRateLimited(() => this.deps.rest.getCandles(u.futureId!, '1m', open, end, false, true), wait) : null;
        const rows = rowsFromCandles(u.id, cash.candles as number[][], fut ? fut.candles as number[][] : null,
          { prevClose: s.prevClose, futPrevClose: s.futPrevClose, futPrevOi: s.futPrevOi });
        sqliteDb.transaction(() => {
          for (const r of rows) if (r.minute >= open && r.minute < close && istDayKey(r.minute) === date) {
            insert.run(date, r.minute, r.instrumentId, r.ltp, r.prevClose, r.volume, r.futLtp, r.futPrevClose, r.futOi, r.futPrevOi);
          }
        })();
        this.backfill.done++;
      }
    } catch (error) {
      this.backfill.error = String((error as Error).message ?? error);
      this.deps.log('Market Flow backfill stopped', { error: this.backfill.error, done: this.backfill.done });
    } finally {
      this.backfill.running = false;
      this.backfill.finishedAt = Date.now();
    }
  }
}
