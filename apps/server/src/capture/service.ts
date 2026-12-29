import fs from 'node:fs';
import path from 'node:path';
import { istDayKey, istTimeOnDay, type CaptureStatus, type LiveTick, type StreamMode } from '@flow/shared';
import type { OptionContract } from '../strategy/options.js';
import { Classifier, GAP_UNCLASSIFIED_MS } from './classify.js';
import { RollingGzipWriter, dayFiles, readNdjsonGz } from './writer.js';

/*
 * Order-flow capture (signal-free, order-free). Records, for one index underlying:
 *  - its front-month and next-month futures in DEPTH mode: every received tick, raw, never de-duplicated;
 *  - the index spot and India VIX: every received tick;
 *  - nearest-expiry options ATM ± 10 strikes, CE and PE (DEPTH): a snapshot each minute (and the 10:15:00 / 15:15:00
 *    snapshots), with the tick's age. The strike that was ATM at 10:15 is followed until 15:30 even if it leaves the window.
 * Market data only — this module has no access to any order, funds or account endpoint.
 * Everything here is defensive: an error is logged and recorded, never thrown into the tick path.
 */

export const OWNER = 'orderflow-capture';
export const OPTION_BAND = 10;
/** Contracts stay subscribed until they are this many strikes from ATM (hysteresis, so the window does not churn). */
export const OPTION_KEEP_BAND = 12;
const PREP = '08:45', START = '09:00', VOLUME_DEADLINE = '09:14', OPEN = '09:15', FIRST_ALERT = '09:16', SNAP_10 = '10:15', SNAP_15 = '15:15', CLOSE = '15:30', STOP = '15:31';
const NO_TICK_ALERT_MS = 60_000;
const DISK_MIN_FREE_PCT = 20;
const SETUP_RETRY_MS = 20_000;

export interface FutContract { id: number; symbol: string | null; expiry: string; lotSize: number | null }

export interface CaptureDeps {
  now(): number;
  pin(ids: number[], mode: StreamMode): Promise<void>;
  unpin(ids: number[]): Promise<void>;
  /** Index futures of the underlying still trading at `at`, nearest expiry first (from the scrip master). */
  futures(underlyingId: number, at: number): Promise<FutContract[]>;
  /** Total volume of the contract on the last trading day before `at` (Sahi daily candle), or null if unknown. */
  prevDayVolume(instrumentId: number, at: number): Promise<{ day: string; volume: number } | null>;
  /** Nearest-expiry option contracts on the ATM strike and `n` strikes either side. */
  optionBand(underlyingId: number, at: number, spotPaise: number, n: number): Promise<OptionContract[]>;
  /** Spot from REST, used only when no spot tick has arrived yet. */
  spotQuote(instrumentId: number): Promise<number | null>;
  tokenExpiresAt(): number | null;
  streamStatus(): { connected: boolean; lastError: string | null };
  diskFreePct(dir: string): number | null;
  clockCheck(): Promise<Record<string, unknown>>;
  /** Refreshes the scrip master when today's copy is missing (runs before the market opens). */
  refreshMaster(): Promise<void>;
  alert(key: string, message: string): void;
  /** After-close work for a finished day (analysis, report, checksummed backup). Must not throw. */
  afterClose(dayDir: string, day: string): Promise<void>;
  log(msg: string, extra?: Record<string, unknown>): void;
}

export interface CaptureSettings { rootDir: string; underlyingId: number; vixId: number; /** Written into the START record; the replay tool passes SIMULATED. */ source?: 'SAHI_LIVE' | 'SIMULATED' }

type Role = 'FUT' | 'IDX' | 'OPT';
interface Tracked { contract: OptionContract; followed: boolean; inWindow: boolean }

interface LiveFuture extends FutContract {
  primary: boolean; ticks: number; last: LiveTick | null; prevQuote: Classifier; sameQuote: Classifier; firstHourSeconds: Set<number>;
}

const weekday = (ms: number) => new Date(Date.parse(`${istDayKey(ms)}T00:00:00Z`)).getUTCDay();

export class OrderflowCapture {
  private day: string | null = null;
  private phase: 'IDLE' | 'RUNNING' | 'DONE' = 'IDLE';
  private starting = false;
  private roles = new Map<number, Role>();
  private futures: LiveFuture[] = [];
  private startedAt: number | null = null;
  private ready = false;
  private lastSetupTry = 0;
  private settingUp = false;
  private preparedDay = '';
  private firstHour = { from: 0, to: 0 };
  private latestVix: LiveTick | null = null;
  private freePct: number | null = null;
  private options = new Map<number, Tracked>();
  private latestOption = new Map<number, LiveTick>();
  private latestSpot: LiveTick | null = null;
  private spotTicks = 0;
  private vixTicks = 0;
  private followedStrike: number | null = null;
  private lastSnapshotMinute = -1;
  private lastSnapshotAt: number | null = null;
  private snapshots = 0;
  private lastFutTickAt: number | null = null;
  private gapAlerted = false;
  private alertedKeys = new Set<string>();
  private alerts: CaptureStatus['alerts'] = [];
  private lastDiskCheck = 0;
  private lastTokenCheck = 0;
  private recentring = false;
  private recentrePending: number | null = null;
  private timer?: NodeJS.Timeout;
  private writers?: { fut: RollingGzipWriter; idx: RollingGzipWriter; opt: RollingGzipWriter; events: RollingGzipWriter };
  private seq = 0;

  constructor(private deps: CaptureDeps, private settings: CaptureSettings) {}

  /** Starts the 1-second scheduler (aligned to whole seconds so minute snapshots land within a few ms of :00). */
  start(): void {
    const loop = () => {
      void this.step().catch(error => this.deps.log('Order-flow capture step failed', { err: String(error) }));
      const now = this.deps.now();
      this.timer = setTimeout(loop, 1000 - (now % 1000) + 2);
      this.timer.unref?.();
    };
    loop();
  }

  async stop(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    if (this.phase === 'RUNNING') await this.finishDay('server stopping');
  }

  /** Called for every tick the stream delivers. O(1); never throws. */
  onTick(tick: LiveTick): void {
    try {
      if (this.phase !== 'RUNNING' || !this.writers) return;
      const role = this.roles.get(tick.instrumentId);
      if (!role) return;
      if (role === 'FUT') {
        const f = this.futures.find(x => x.id === tick.instrumentId);
        if (f) this.updateLive(f, tick);
        this.lastFutTickAt = tick.receivedAt;
        if (this.gapAlerted) { this.gapAlerted = false; this.event('FUT_TICKS_RESUMED', {}); }
        this.writers.fut.write(futRecord(tick, ++this.seq));
      } else if (role === 'IDX') {
        if (tick.instrumentId === this.settings.underlyingId) { this.latestSpot = tick; this.spotTicks++; } else { this.latestVix = tick; this.vixTicks++; }
        this.writers.idx.write(idxRecord(tick, ++this.seq));
      } else {
        this.latestOption.set(tick.instrumentId, tick);
      }
    } catch (error) {
      this.deps.log('Order-flow capture tick failed', { err: String(error) });
    }
  }

  /** Tick-stream connect/disconnect, stored next to the data so gaps are visible. */
  onStreamEvent(e: { type: 'CONNECTED' | 'DISCONNECTED'; code?: number }): void {
    if (this.phase === 'RUNNING') this.event(e.type === 'CONNECTED' ? 'WS_CONNECTED' : 'WS_DISCONNECTED', { code: e.code ?? null });
  }

  /** True when only the capture needs this instrument (the server then skips its own per-tick storage and UI fan-out). */
  owns(instrumentId: number): boolean { return this.roles.has(instrumentId); }

  /** Running estimate for the live screen only; the stored raw ticks are the record. */
  private updateLive(f: LiveFuture, tick: LiveTick): void {
    const prev = f.last?.quote, q = tick.quote, gap = f.last ? tick.receivedAt - f.last.receivedAt : 0;
    f.ticks++; f.last = tick;
    const { from, to } = this.firstHour;
    if (tick.receivedAt >= from && tick.receivedAt < to) f.firstHourSeconds.add(Math.floor(tick.receivedAt / 1000));
    if (!q) return;
    if (!prev) { f.prevQuote.seed(tick.lastTradePricePaise); f.sameQuote.seed(tick.lastTradePricePaise); return; }
    const dv = q.volumeToday - prev.volumeToday;
    if (dv <= 0) return;
    if (gap > GAP_UNCLASSIFIED_MS) { f.prevQuote.addGap(dv, tick.lastTradePricePaise); f.sameQuote.addGap(dv, tick.lastTradePricePaise); return; }
    const at = tick.lastTradeTime ?? tick.receivedAt, inHour = at >= from && at < to;
    f.prevQuote.add(dv, tick.lastTradePricePaise, prev.bestBuys?.[0]?.price ?? null, prev.bestSells?.[0]?.price ?? null, inHour);
    f.sameQuote.add(dv, tick.lastTradePricePaise, q.bestBuys?.[0]?.price ?? null, q.bestSells?.[0]?.price ?? null, inHour);
  }

  status(): CaptureStatus {
    const w = this.writers ? Object.values(this.writers) : [];
    const now = this.deps.now(), { from, to } = this.firstHour;
    const elapsed = Math.max(0, Math.floor((Math.min(now, to) - from) / 1000));
    return {
      enabled: true, phase: this.phase, day: this.day, startedAt: this.startedAt, ready: this.ready,
      futures: this.futures.map(f => ({
        id: f.id, symbol: f.symbol, expiry: f.expiry, primary: f.primary, ticks: f.ticks, lastTickAt: f.last?.receivedAt ?? null,
        lastPrice: f.last?.lastTradePricePaise ?? null, bid: f.last?.quote?.bestBuys?.[0]?.price ?? null, ask: f.last?.quote?.bestSells?.[0]?.price ?? null,
        volumeToday: f.last?.quote?.volumeToday ?? null,
        cvdFirstHourPrevQuote: f.prevQuote.cvdFirstHour, cvdFirstHourSameQuote: f.sameQuote.cvdFirstHour,
        cvdDayPrevQuote: f.prevQuote.cvdDay, cvdDaySameQuote: f.sameQuote.cvdDay,
        firstHourMissingSec: Math.max(0, elapsed - f.firstHourSeconds.size)
      })),
      spot: this.latestSpot?.lastTradePricePaise ?? null, vix: this.latestVix?.lastTradePricePaise ?? null,
      spotTicks: this.spotTicks, vixTicks: this.vixTicks, options: this.options.size, followedStrike: this.followedStrike,
      lastSnapshotAt: this.lastSnapshotAt, snapshots: this.snapshots, diskFreePct: this.freePct,
      dropped: w.reduce((n, x) => n + x.stats.dropped, 0), writerErrors: w.flatMap(x => x.stats.errors).slice(-10), alerts: this.alerts.slice(-20)
    };
  }

  /** One scheduler step; public so tests and the simulated replay can drive a virtual clock. */
  async step(now = this.deps.now()): Promise<void> {
    const day = istDayKey(now);
    const at = (hhmm: string) => istTimeOnDay(now, hhmm);
    const isWeekday = weekday(now) >= 1 && weekday(now) <= 5;

    if (this.phase === 'RUNNING' && (this.day !== day || now >= at(STOP))) { await this.finishDay('session end'); return; }
    if (this.phase === 'DONE' && this.day !== day) this.phase = 'IDLE';
    if (this.phase === 'IDLE' && isWeekday && now >= at(PREP) && now < at(START) && this.preparedDay !== day) {
      // Before the open, so the import cannot disturb live ticks.
      this.preparedDay = day;
      await this.deps.refreshMaster().catch(error => this.deps.log('Order-flow capture: scrip master refresh failed', { err: String(error) }));
      return;
    }
    if (this.phase === 'IDLE' && isWeekday && now >= at(START) && now < at(STOP) && !this.starting) { await this.startDay(now); return; }
    if (this.phase !== 'RUNNING' || !this.writers) return;

    for (const w of Object.values(this.writers)) w.rotateIfNeeded(now);
    if (now % 5000 < 1000) for (const w of Object.values(this.writers)) w.flush();

    const minute = Math.floor(now / 60_000);
    if (minute !== this.lastSnapshotMinute && now >= at(OPEN) && now <= at(CLOSE) + 999) {
      this.lastSnapshotMinute = minute;
      this.snapshot(now, minute * 60_000);
      void this.recentre(now).catch(error => this.event('ERROR', { where: 'recentre', message: String(error) }));
    }
    this.checkAlerts(now, at);
    if (!this.ready && !this.settingUp && now - this.lastSetupTry >= SETUP_RETRY_MS) await this.setupContracts(now);
  }

  private async startDay(now: number): Promise<void> {
    this.starting = true;
    try {
      const day = istDayKey(now);
      this.resetDay(day, now);
      const root = this.settings.rootDir;
      const restored = await this.restoreFollowedStrike(path.join(root, day));
      this.writers = {
        fut: new RollingGzipWriter(root, 'fut', this.deps.now), idx: new RollingGzipWriter(root, 'idx', this.deps.now),
        opt: new RollingGzipWriter(root, 'opt', this.deps.now), events: new RollingGzipWriter(root, 'events', this.deps.now)
      };
      this.phase = 'RUNNING';
      this.event('START', { day, source: this.settings.source ?? 'SAHI_LIVE', lateStart: now > istTimeOnDay(now, OPEN), restoredFollowedStrike: restored,
        underlyingId: this.settings.underlyingId, vixId: this.settings.vixId });
      this.checkDisk(now, true);
      void this.deps.clockCheck().then(r => {
        this.event('CLOCK', r);
        if (r.ntpSynchronized === 'no') this.raise('CLOCK_NOT_SYNCED', 'The server clock is not NTP-synchronised; receive times may be wrong.');
      }).catch(error => this.event('CLOCK', { error: String(error) }));
      await this.setupContracts(now);
    } finally {
      this.starting = false;
    }
  }

  /** After a mid-day restart: the strike that was ATM at 10:15 comes from today's own event files. */
  private async restoreFollowedStrike(dayDir: string): Promise<number | null> {
    try { for (const f of dayFiles(dayDir, 'events')) await readNdjsonGz(f, r => { if (r.type === 'FOLLOW_STRIKE') this.followedStrike = r.strike; }); }
    catch (error) { this.deps.log('Order-flow capture: could not read earlier events', { err: String(error) }); }
    return this.followedStrike;
  }

  /** Chooses and subscribes today's instruments. Retried every 20 s until it succeeds (token not approved yet, REST errors…). */
  private async setupContracts(now: number): Promise<void> {
    this.settingUp = true;
    this.lastSetupTry = now;
    try {
      this.roles.set(this.settings.underlyingId, 'IDX');
      this.roles.set(this.settings.vixId, 'IDX');
      await this.deps.pin([this.settings.underlyingId, this.settings.vixId], 'QUOTE');

      // Futures: always the front month AND the next month, subscribed before the primary is known so no tick waits for it.
      if (!this.futures.length) {
        const futs = (await this.deps.futures(this.settings.underlyingId, now)).slice(0, 2);
        if (!futs.length) throw new Error(`no futures in the scrip master for underlying #${this.settings.underlyingId}`);
        this.futures = futs.map(f => ({ ...f, primary: false, ticks: 0, last: null, prevQuote: new Classifier(), sameQuote: new Classifier(), firstHourSeconds: new Set<number>() }));
        for (const f of futs) this.roles.set(f.id, 'FUT');
        await this.deps.pin(futs.map(f => f.id), 'DEPTH');
      }
      if (!this.options.size) await this.recentre(now);
      if (this.followedStrike != null) await this.addFollowed(now, this.followedStrike);

      // Primary (for Setup 1) = higher total volume on the previous trading day.
      if (!this.futures.some(f => f.primary)) {
        const volumes = await Promise.all(this.futures.map(f => this.deps.prevDayVolume(f.id, now).catch(() => null)));
        const unknown = volumes.some(v => v == null);
        if (unknown && now < istTimeOnDay(now, VOLUME_DEADLINE)) throw new Error('previous-day futures volume not available yet');
        const primary = !unknown && volumes.length === 2 && volumes[1]!.volume > volumes[0]!.volume ? 1 : 0;
        this.futures[primary].primary = true;
        this.event('ROLLOVER_CHOICE', {
          rule: 'contract with the higher total volume on the previous trading day; tie or unknown → front month', volumeUnknown: unknown,
          contracts: this.futures.map((f, i) => ({ id: f.id, symbol: f.symbol, expiry: f.expiry, lotSize: f.lotSize, prevDay: volumes[i]?.day ?? null, prevDayVolume: volumes[i]?.volume ?? null })),
          primaryId: this.futures[primary].id
        });
        this.deps.log('Order-flow capture: futures for today', { primary: this.futures[primary].symbol, contracts: this.futures.map(f => f.symbol), volumeUnknown: unknown });
        if (unknown) this.raise('ROLLOVER_VOLUME_UNKNOWN', 'Previous-day futures volume was unavailable, so the front month was used without comparing volumes.');
      }
      if (!this.options.size) throw new Error('no option window yet (spot or scrip master missing)');
      this.ready = true;
      this.event('READY', { futures: this.futures.map(f => f.id), options: this.options.size });
    } catch (error) {
      this.event('SETUP_RETRY', { message: String(error) });
      this.deps.log('Order-flow capture setup incomplete, retrying', { err: String(error) });
    } finally {
      this.settingUp = false;
    }
  }

  private async addFollowed(now: number, strike: number): Promise<void> {
    const list = (await this.deps.optionBand(this.settings.underlyingId, now, strike, 0)).filter(c => c.strike === strike);
    for (const c of list) {
      const t = this.options.get(c.id);
      if (t) t.followed = true; else this.options.set(c.id, { contract: c, followed: true, inWindow: false });
      this.roles.set(c.id, 'OPT');
    }
    if (list.length) await this.deps.pin(list.map(c => c.id), 'DEPTH');
  }

  private resetDay(day: string, now: number): void {
    this.day = day; this.startedAt = now; this.ready = false; this.latestVix = null;
    this.firstHour = { from: istTimeOnDay(now, OPEN), to: istTimeOnDay(now, SNAP_10) };
    this.roles = new Map(); this.futures = []; this.options = new Map(); this.latestOption = new Map();
    this.latestSpot = null; this.spotTicks = 0; this.vixTicks = 0; this.followedStrike = null;
    this.lastSnapshotMinute = -1; this.lastSnapshotAt = null; this.snapshots = 0;
    this.lastFutTickAt = null; this.gapAlerted = false; this.alertedKeys = new Set(); this.alerts = [];
    this.lastDiskCheck = 0; this.lastTokenCheck = 0; this.seq = 0;
  }

  private async finishDay(reason: string): Promise<void> {
    const day = this.day, writers = this.writers;
    this.phase = 'DONE';
    this.event('STOP', {
      reason, futures: this.futures.map(f => ({ id: f.id, symbol: f.symbol, ticks: f.ticks })), spotTicks: this.spotTicks, vixTicks: this.vixTicks,
      snapshots: this.snapshots, writers: writers ? Object.values(writers).map(w => ({ kind: w.kind, records: w.stats.records, dropped: w.stats.dropped, files: w.stats.files.length, errors: w.stats.errors.length })) : []
    });
    const ids = [...this.roles.keys()];
    this.roles = new Map();
    this.writers = undefined;
    await this.deps.unpin(ids).catch(() => undefined);
    if (writers) await Promise.all(Object.values(writers).map(w => w.close()));
    if (day && reason === 'session end') await this.deps.afterClose(path.join(this.settings.rootDir, day), day).catch(error => this.deps.log('Order-flow after-close work failed', { err: String(error) }));
  }

  /** Minute snapshot of every tracked option (the 10:15:00 and 15:15:00 slots are labelled). */
  private snapshot(now: number, slotMs: number): void {
    if (!this.writers) return;
    const label = slotMs === istTimeOnDay(slotMs, SNAP_10) ? '10:15:00' : slotMs === istTimeOnDay(slotMs, SNAP_15) ? '15:15:00' : 'minute';
    const spot = this.latestSpot;
    if (label === '10:15:00' && spot && this.followedStrike == null) {
      const atm = nearestStrike([...this.options.values()].map(t => t.contract.strike), spot.lastTradePricePaise);
      if (atm != null) {
        this.followedStrike = atm;
        for (const t of this.options.values()) if (t.contract.strike === atm) t.followed = true;
        this.event('FOLLOW_STRIKE', { strike: atm, spot: spot.lastTradePricePaise, rule: 'the strike that was ATM at 10:15 is kept until 15:30' });
      }
    }
    for (const [id, t] of this.options) {
      const tick = this.latestOption.get(id);
      const q = tick?.quote;
      this.writers.opt.write({
        k: 'snap', at: now, slot: slotMs, label, id, sym: t.contract.symbol, type: t.contract.optionType, strike: t.contract.strike, expiry: t.contract.expiry,
        inWindow: t.inWindow, followed: t.followed,
        p: tick?.lastTradePricePaise ?? null, t: tick?.lastTradeTime ?? null, r: tick?.receivedAt ?? null,
        bp: q?.bestBuys?.[0]?.price ?? null, bq: q?.bestBuys?.[0]?.qty ?? null, ap: q?.bestSells?.[0]?.price ?? null, aq: q?.bestSells?.[0]?.qty ?? null,
        v: q?.volumeToday ?? null, oi: q?.openInterest ?? null,
        ageMs: tick ? now - tick.receivedAt : null, tradeAgeMs: tick?.lastTradeTime != null ? now - tick.lastTradeTime : null
      });
    }
    this.writers.opt.write({ k: 'spot', at: now, slot: slotMs, label, id: this.settings.underlyingId, p: spot?.lastTradePricePaise ?? null, r: spot?.receivedAt ?? null, ageMs: spot ? now - spot.receivedAt : null });
    this.snapshots++;
    this.lastSnapshotAt = now;
  }

  /** Re-centres the option window on spot: subscribe new strikes, drop strikes far from ATM unless followed. */
  private async recentre(now: number): Promise<void> {
    if (this.phase !== 'RUNNING') return;
    if (this.recentring) { this.recentrePending = now; return; } // re-run with the latest spot once the current one finishes
    this.recentring = true;
    try {
      const spot = this.latestSpot?.lastTradePricePaise ?? await this.deps.spotQuote(this.settings.underlyingId);
      if (!spot) return;
      const [window, keep] = await Promise.all([
        this.deps.optionBand(this.settings.underlyingId, now, spot, OPTION_BAND),
        this.deps.optionBand(this.settings.underlyingId, now, spot, OPTION_KEEP_BAND)
      ]);
      if (this.phase !== 'RUNNING') return;
      const inWindow = new Set(window.map(c => c.id)), keepIds = new Set(keep.map(c => c.id));
      const added: number[] = [], removed: number[] = [];
      for (const c of window) if (!this.options.has(c.id)) {
        this.options.set(c.id, { contract: c, followed: this.followedStrike != null && c.strike === this.followedStrike, inWindow: true });
        this.roles.set(c.id, 'OPT');
        added.push(c.id);
      }
      for (const [id, t] of this.options) {
        t.inWindow = inWindow.has(id);
        if (!t.followed && !keepIds.has(id)) { this.options.delete(id); this.latestOption.delete(id); this.roles.delete(id); removed.push(id); }
      }
      if (added.length) await this.deps.pin(added, 'DEPTH');
      if (removed.length) await this.deps.unpin(removed);
      if (added.length || removed.length) this.event('OPTION_WINDOW', { spot, expiry: window[0]?.expiry ?? null, added, removed, tracked: this.options.size });
    } finally {
      this.recentring = false;
      const pending = this.recentrePending;
      this.recentrePending = null;
      if (pending != null) void this.recentre(pending).catch(error => this.event('ERROR', { where: 'recentre', message: String(error) }));
    }
  }

  private checkAlerts(now: number, at: (hhmm: string) => number): void {
    const market = now >= at(OPEN) && now < at(CLOSE);
    if (now >= at(FIRST_ALERT) && now < at(CLOSE) && this.futures.every(f => f.ticks === 0))
      this.raise('NO_FUT_TICKS_0916', `No futures ticks by 09:16 IST on ${this.day} (or the exchange is closed today).`);
    // Futures go quiet between the pre-open and 09:15, so silence is counted from the open at the earliest.
    const quietSince = this.lastFutTickAt == null ? null : Math.max(this.lastFutTickAt, at(OPEN));
    if (market && quietSince != null && now - quietSince > NO_TICK_ALERT_MS && !this.gapAlerted) {
      this.gapAlerted = true;
      this.event('FUT_TICK_GAP', { since: quietSince });
      this.raise(`FUT_GAP_${this.lastFutTickAt}`, `No futures ticks for ${Math.round((now - quietSince) / 1000)} s during market hours.`);
    }
    if (now - this.lastTokenCheck >= 60_000) {
      this.lastTokenCheck = now;
      const exp = this.deps.tokenExpiresAt(), err = this.deps.streamStatus().lastError ?? '';
      if (exp == null || exp <= now) this.raise('TOKEN_EXPIRED', 'The Sahi market-data token is missing or expired (approve the key in the Sahi dashboard).');
      else if (/4401|not approved|authenticat/i.test(err)) this.raise('TOKEN_REJECTED', 'The Sahi tick stream rejected the token (4401 / not approved).');
    }
    this.checkDisk(now, false);
  }

  private checkDisk(now: number, force: boolean): void {
    if (!force && now - this.lastDiskCheck < 5 * 60_000) return;
    this.lastDiskCheck = now;
    const free = this.freePct = this.deps.diskFreePct(this.settings.rootDir);
    if (free != null && free < DISK_MIN_FREE_PCT) this.raise('DISK_LOW', `Disk space below ${DISK_MIN_FREE_PCT}% (${free.toFixed(1)}% free) where order-flow files are written.`);
    if (force) this.event('DISK', { freePct: free });
  }

  /** One alert per key per day: logged, stored with the data, and sent through the alert sink. */
  private raise(key: string, message: string): void {
    if (this.alertedKeys.has(key)) return;
    this.alertedKeys.add(key);
    const at = this.deps.now();
    this.alerts.push({ at, key, message });
    this.event('ALERT', { key, message });
    try { this.deps.alert(key, message); } catch { /* alert sink failures never matter to the capture */ }
  }

  private event(type: string, data: Record<string, unknown>): void {
    try { this.writers?.events.write({ k: 'event', r: this.deps.now(), type, ...data }); } catch { /* recorded by the writer */ }
  }
}

export function nearestStrike(strikes: number[], spot: number): number | null {
  let best: number | null = null;
  for (const s of strikes) if (best == null || Math.abs(s - spot) < Math.abs(best - spot)) best = s;
  return best;
}

/** Raw futures tick, every field Sahi sends (prices in paise), plus local receive time and arrival order. */
export function futRecord(tick: LiveTick, seq: number) {
  const q = tick.quote;
  return {
    s: seq, r: tick.receivedAt, id: tick.instrumentId, t: tick.lastTradeTime, p: tick.lastTradePricePaise,
    q: q?.lastTradeQty ?? null, v: q?.volumeToday ?? null, oi: q?.openInterest ?? null, poi: q?.prevOpenInterest ?? null,
    atp: q?.averagePrice ?? null, tb: q?.totalBuyQty ?? null, ts: q?.totalSellQty ?? null,
    o: q?.openPrice ?? null, h: q?.highPrice ?? null, l: q?.lowPrice ?? null, pc: q?.prevClosePrice ?? null,
    b: q?.bestBuys?.map(x => [x.price, x.qty, x.numOrders]) ?? null, a: q?.bestSells?.map(x => [x.price, x.qty, x.numOrders]) ?? null
  };
}

export function idxRecord(tick: LiveTick, seq: number) {
  const q = tick.quote;
  return { s: seq, r: tick.receivedAt, id: tick.instrumentId, t: tick.lastTradeTime, p: tick.lastTradePricePaise, o: q?.openPrice ?? null, h: q?.highPrice ?? null, l: q?.lowPrice ?? null, pc: q?.prevClosePrice ?? null };
}

/** Percentage of free space on the filesystem holding `dir` (null when it cannot be read). */
export function diskFreePct(dir: string): number | null {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const s = fs.statfsSync(dir);
    return s.blocks > 0 ? (Number(s.bavail) / Number(s.blocks)) * 100 : null;
  } catch { return null; }
}
