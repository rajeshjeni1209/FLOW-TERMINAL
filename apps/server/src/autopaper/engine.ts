import {
  istDayKey, istMinutes, istTimeOnDay, isRegularSession, isTickStale,
  type AutoPaperSettings, type AutoPaperStatus, type SetupLive, type AutoPaperSummary, type AutoPaperTrade, type LevelBar, type LiveTick, type SrBand, type WickSetup
} from '@flow/shared';
import { dropFilledDays, sessionZones, zoneTolerance } from '../analysis/levels.js';
import { CHARGE_PRESETS, orderCharges } from '../backtest/charges.js';
import type { OptionContract } from '../strategy/options.js';
import { evaluateGates } from '../trading/gates.js';
import { AutoPaperRepository } from './repository.js';
import { RULES, bandsFor, exitFor, findSetups, pendingPin } from './setup.js';

const FIVE = 300_000, DAY = 86_400_000;
/** Evaluate this long after a 5-minute candle closes, so Sahi has finalised it; give up waiting for it after CANDLE_WAIT_MS. */
const EVAL_DELAY_MS = 4_000, CANDLE_WAIT_MS = 60_000, CONTEXT_RETRY_MS = 60_000, TICK_MS = 5_000;
const hhmm = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export interface AutoPaperDeps {
  /** Candles (paise, ascending open times). */
  candles(instrumentId: number, size: '5m' | '15m' | '1d' | '1m', from: number, to: number): Promise<LevelBar[]>;
  /** REST last traded price (paise) or null. */
  quote(instrumentId: number): Promise<number | null>;
  tick(instrumentId: number): LiveTick | undefined;
  pin(ids: number[]): Promise<void>;
  /** Nearest-expiry ATM contract from the scrip master. */
  contract(underlyingId: number, at: number, spot: number, type: 'CE' | 'PE'): Promise<OptionContract | null>;
  name(instrumentId: number): string;
  /** Options / futures cannot be underlyings (the engine buys options OF the underlying). */
  isDerivative(instrumentId: number): boolean;
  log(msg: string, extra?: Record<string, unknown>): void;
}

interface DayContext { date: string; bands: SrBand[]; note: string | null; ready: boolean; triedAt: number; lastEvaluated: number | null; setups: WickSetup[]; handled: Set<number> }

/**
 * Stage 5 step 3 — the user's setup traded AUTOMATICALLY in PAPER mode on live Sahi data. Paper fills only: this class
 * has no execution provider and can never place, modify or cancel an order. Decisions use closed 5-minute candles of the
 * underlying; entries need fresh ticks (stale → no entry); exits are watched every few seconds on live underlying ticks.
 */
export class AutoPaperEngine {
  private repo = new AutoPaperRepository();
  private ctx = new Map<number, DayContext>();
  private busy = false;
  /** Last time an error was logged per underlying (errors repeat every tick while the network is down). */
  private lastError = new Map<number, number>();
  /** Live setup view per underlying, recomputed once per closed 5-minute candle. */
  private liveCache = new Map<number, { key: string; value: SetupLive }>();
  private timer?: NodeJS.Timeout;

  constructor(private deps: AutoPaperDeps) {}

  async start(): Promise<void> {
    const s = this.repo.settings();
    const ids = [...(s.enabled ? s.underlyings : []), ...this.repo.openTrades().flatMap(t => [t.underlyingId, t.optionId])];
    if (ids.length) await this.deps.pin(ids).catch(() => undefined);
    this.timer = setInterval(() => { void this.tick(); }, TICK_MS);
    this.timer.unref();
  }

  stop(): void { if (this.timer) clearInterval(this.timer); }

  settings(): AutoPaperSettings { return this.repo.settings(); }

  async updateSettings(patch: Partial<AutoPaperSettings>, now = Date.now()): Promise<AutoPaperSettings> {
    const next = { ...this.repo.settings(), ...patch };
    const errors: string[] = [];
    if (typeof next.enabled !== 'boolean') errors.push('enabled must be true or false');
    if (!Array.isArray(next.underlyings) || next.underlyings.some(id => !Number.isSafeInteger(id) || id <= 0) || next.underlyings.length > 5) errors.push('underlyings must be up to 5 instrument IDs');
    for (const k of ['lots', 'maxTradesPerDay', 'stopAfterLosses'] as const) if (!Number.isInteger(next[k]) || next[k] < 1 || next[k] > 10) errors.push(`${k} must be an integer 1–10`);
    if (!(next.maxDailyLoss > 0)) errors.push('maxDailyLoss must be > 0');
    if (!(next.slippagePct >= 0 && next.slippagePct <= 5)) errors.push('slippagePct must be 0–5');
    for (const k of ['windowStart', 'windowEnd', 'exitTime'] as const) if (!HHMM.test(next[k])) errors.push(`${k} must be HH:MM`);
    const o = next.dayOverride;
    if (o != null && (!/^\d{4}-\d{2}-\d{2}$/.test(String(o.date)) || !HHMM.test(String(o.windowEnd)) || !Number.isInteger(o.maxTradesPerDay) || o.maxTradesPerDay < 1 || o.maxTradesPerDay > 10
      || !(hhmm(next.windowStart) < hhmm(o.windowEnd) && hhmm(o.windowEnd) < hhmm(next.exitTime)))) errors.push('dayOverride needs date YYYY-MM-DD, windowEnd between windowStart and exitTime, maxTradesPerDay 1–10');
    if (!errors.length && !(hhmm(next.windowStart) < hhmm(next.windowEnd) && hhmm(next.windowEnd) < hhmm(next.exitTime) && hhmm(next.exitTime) <= hhmm('15:25'))) errors.push('need windowStart < windowEnd < exitTime ≤ 15:25');
    const derivatives = (Array.isArray(next.underlyings) ? next.underlyings : []).filter(id => this.deps.isDerivative(id));
    if (derivatives.length) errors.push(`${derivatives.map(id => this.deps.name(id)).join(', ')}: an option / future cannot be an underlying — add the index or stock itself`);
    if (errors.length) throw new Error(errors.join('; '));
    next.underlyings = [...new Set(next.underlyings)];
    this.repo.saveSettings(next);
    this.repo.event(now, istDayKey(now), null, 'SETTINGS', `Settings saved: ${next.enabled ? 'ON' : 'OFF'}${o ? ` — ${o.date} only: entries until ${o.windowEnd}, max ${o.maxTradesPerDay} trades` : ''}, ${next.underlyings.map(id => this.deps.name(id)).join(', ') || 'no instrument'}, ${next.lots} lot(s), ${next.maxTradesPerDay}/day, daily loss ₹${next.maxDailyLoss}`);
    if (next.enabled && next.underlyings.length) await this.deps.pin(next.underlyings).catch(() => undefined);
    return next;
  }

  /** One engine step (every few seconds). Public for tests. */
  async tick(now = Date.now()): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const s = effective(this.repo.settings(), now), today = istDayKey(now);
      for (const t of this.repo.openTrades()) if (t.tradeDate < today) await this.closeFromHistory(t, s, now);
      if (!isRegularSession(now)) return;
      if (s.enabled && s.underlyings.length && !this.repo.ranOn(today)) this.repo.event(now, today, null, 'RUNNING', `Engine running (PAPER) on ${s.underlyings.map(id => this.deps.name(id)).join(', ')}`);
      // Open positions are always managed, even after the engine is switched off.
      for (const t of this.repo.openTrades()) await this.manage(t, s, now);
      if (!s.enabled) return;
      for (const id of s.underlyings) {
        if (this.deps.isDerivative(id)) continue;
        try { await this.evaluate(id, s, now); } catch (error) {
          if (now - (this.lastError.get(id) ?? 0) < 60_000) continue;
          this.lastError.set(id, now);
          this.repo.event(now, today, id, 'ERROR', `Evaluation failed: ${(error as Error).message} (retrying every 5 s; logged at most once a minute)`);
          this.deps.log('Auto paper evaluation failed', { instrumentId: id, err: (error as Error).message });
        }
      }
    } finally { this.busy = false; }
  }

  private async context(id: number, now: number): Promise<DayContext> {
    const date = istDayKey(now);
    let c = this.ctx.get(id);
    if (!c || c.date !== date) { c = { date, bands: [], note: null, ready: false, triedAt: 0, lastEvaluated: null, setups: [], handled: new Set() }; this.ctx.set(id, c); }
    if (c.ready || now - c.triedAt < CONTEXT_RETRY_MS) return c;
    c.triedAt = now;
    const dayOpen = istTimeOnDay(now, '09:15');
    const daily = dropFilledDays(await this.deps.candles(id, '1d', dayOpen - 200 * DAY, dayOpen - 1)).filter(d => istDayKey(d.timestamp) < date).slice(-180);
    const prev = daily.at(-1);
    if (!prev) { c.note = 'Previous session not found in the daily candles — no levels, no trades.'; return c; }
    const tol = zoneTolerance(daily, prev.close);
    const bars15 = (await this.deps.candles(id, '15m', dayOpen - 30 * DAY, dayOpen - 1)).filter(b => b.timestamp + 15 * 60_000 <= dayOpen);
    const zones = sessionZones(bars15, daily, date, prev.close, istDayKey);
    c.bands = bandsFor(zones, prev, tol);
    c.note = bars15.length ? null : 'No 15-minute history: bands are daily swings and PDH / PDL only.';
    c.ready = true;
    this.repo.event(now, date, id, 'LEVELS', `${c.bands.length} bands for today: ${c.bands.map(b => `${b.name} ${(b.lo / 100).toFixed(2)}–${(b.hi / 100).toFixed(2)}`).join(' · ')}`);
    return c;
  }

  private async evaluate(id: number, s: AutoPaperSettings, now: number): Promise<void> {
    const c = await this.context(id, now);
    if (!c.ready) return;
    const dayOpen = istTimeOnDay(now, '09:15');
    const k = Math.floor((now - dayOpen) / FIVE);
    if (k < 1) return;
    const lastClose = dayOpen + k * FIVE;
    if ((c.lastEvaluated ?? 0) >= lastClose || now < lastClose + EVAL_DELAY_MS) return;
    const bars = (await this.deps.candles(id, '5m', dayOpen, now)).filter(b => b.timestamp >= dayOpen && b.timestamp + FIVE <= now);
    const newest = bars.at(-1);
    if (!newest || newest.timestamp + FIVE < lastClose) {
      if (now - lastClose < CANDLE_WAIT_MS) return;
      c.lastEvaluated = lastClose;
      this.repo.event(now, c.date, id, 'DATA', `The ${new Date(lastClose - FIVE + 19_800_000).toISOString().slice(11, 16)} candle was not returned by Sahi — no entry on it.`);
      return;
    }
    c.lastEvaluated = lastClose;
    c.setups = findSetups(bars, c.bands, { start: s.windowStart, end: s.windowEnd });
    for (const setup of c.setups) {
      if (c.handled.has(setup.decisionAt)) continue;
      c.handled.add(setup.decisionAt);
      if (setup.decisionAt < lastClose) { this.repo.event(now, c.date, id, 'MISSED', `${setup.side} setup at ${setup.band.name} confirmed earlier (engine was not evaluating then) — not traded late.`); continue; }
      await this.tryEnter(id, setup, s, now);
    }
  }

  /** First limit that blocks a new entry today, or null. */
  private blocked(s: AutoPaperSettings, today: string): string | null {
    const trades = this.repo.tradesOn(today), closed = trades.filter(t => t.status === 'CLOSED');
    const net = closed.reduce((a, t) => a + (t.net ?? 0), 0);
    if (trades.length >= s.maxTradesPerDay) return `${trades.length} trade(s) today (limit ${s.maxTradesPerDay})`;
    if (this.repo.openTrades().length) return 'A position is already open';
    if (lossStreak(closed) >= s.stopAfterLosses) return `${lossStreak(closed)} losses in a row (limit ${s.stopAfterLosses})`;
    if (net <= -s.maxDailyLoss) return `Daily loss ₹${(-net).toFixed(0)} reached the limit ₹${s.maxDailyLoss}`;
    return null;
  }

  private async tryEnter(id: number, setup: WickSetup, s: AutoPaperSettings, now: number): Promise<void> {
    const date = istDayKey(now), label = `${setup.side} setup at ${setup.band.name}`;
    const skip = (why: string) => this.repo.event(now, date, id, 'SKIPPED', `${label}: ${why}`);
    if (setup.target == null) return skip('no band beyond 1R for a target');
    const block = this.blocked(s, date);
    if (block) return skip(block);
    const tick = this.deps.tick(id);
    if (!tick || isTickStale(tick, now)) return skip('underlying ticks are stale — no new entry on stale data');
    const spot = tick.lastTradePricePaise;
    if (exitFor(setup.side, setup.stop, setup.target, spot)) return skip(`price ${(spot / 100).toFixed(2)} is already at the stop or target`);
    const contract = await this.deps.contract(id, now, spot, setup.side);
    if (!contract) return skip('no listed ATM contract for the nearest expiry in the scrip master');
    if (!contract.lotSize) return skip(`lot size unknown for ${contract.symbol ?? contract.id}`);
    const ltp = await this.optionPrice(contract.id, now);
    if (!ltp) return skip(`no price for ${contract.symbol ?? contract.id}`);
    const entryPrice = Math.round(ltp * (1 + s.slippagePct / 100)), qty = s.lots * contract.lotSize;
    const trade = this.repo.open({
      underlyingId: id, underlyingName: this.deps.name(id), tradeDate: date, side: setup.side, optionId: contract.id, optionSymbol: contract.symbol,
      strike: contract.strike, expiry: contract.expiry, lots: s.lots, lotSize: contract.lotSize, qty, entryAt: now, entryPrice, indexEntry: spot,
      stop: setup.stop, target: setup.target, band: setup.band.name
    }, setup);
    await this.deps.pin([contract.id]).catch(() => undefined);
    this.repo.event(now, date, id, 'ENTRY', `PAPER BUY ${qty} × ${contract.symbol ?? contract.id} @ ${(entryPrice / 100).toFixed(2)} (LTP ${(ltp / 100).toFixed(2)} + ${s.slippagePct}% slippage) — ${label}; stop ${(setup.stop / 100).toFixed(2)}, target ${(setup.target / 100).toFixed(2)} on the underlying (trade #${trade.id})`);
  }

  private async optionPrice(id: number, now: number): Promise<number | null> {
    const t = this.deps.tick(id);
    if (t && !isTickStale(t, now) && t.lastTradePricePaise > 0) return t.lastTradePricePaise;
    const q = await this.deps.quote(id).catch(() => null);
    return q && q > 0 ? q : null;
  }

  private async manage(t: AutoPaperTrade, s: AutoPaperSettings, now: number): Promise<void> {
    const tick = this.deps.tick(t.underlyingId);
    const fresh = tick && !isTickStale(tick, now) ? tick.lastTradePricePaise : null;
    const timeUp = istMinutes(now) >= hhmm(s.exitTime);
    const reason = timeUp ? 'TIME' : fresh != null ? exitFor(t.side, t.stop, t.target, fresh) : null;
    if (!reason) return;
    const ltp = await this.optionPrice(t.optionId, now);
    if (!ltp) { this.repo.event(now, t.tradeDate, t.underlyingId, 'DATA', `Exit (${reason}) wanted for trade #${t.id} but no option price — retrying.`); return; }
    this.closeTrade(t, s, now, ltp, fresh, reason);
  }

  private closeTrade(t: AutoPaperTrade, s: AutoPaperSettings, at: number, ltp: number, index: number | null, reason: AutoPaperTrade['exitReason'] & string): void {
    const exitPrice = Math.round(ltp * (1 - s.slippagePct / 100));
    const gross = (exitPrice - t.entryPrice) / 100 * t.qty;
    const charges = orderCharges(CHARGE_PRESETS.OPTIONS, 'BUY', t.entryPrice, t.qty) + orderCharges(CHARGE_PRESETS.OPTIONS, 'SELL', exitPrice, t.qty);
    const net = gross - charges;
    this.repo.close(t.id, { exitAt: at, exitPrice, indexExit: index, exitReason: reason, gross, charges, net });
    this.repo.event(at, t.tradeDate, t.underlyingId, 'EXIT', `PAPER SELL ${t.qty} × ${t.optionSymbol ?? t.optionId} @ ${(exitPrice / 100).toFixed(2)} — ${reason}; net ₹${net.toFixed(2)} after ₹${charges.toFixed(2)} charges (trade #${t.id})`);
  }

  /** A position left open on an earlier day (app was off): closed at that day's last option close up to the exit time. */
  private async closeFromHistory(t: AutoPaperTrade, s: AutoPaperSettings, now: number): Promise<void> {
    const end = istTimeOnDay(t.entryAt, s.exitTime);
    const bars = await this.deps.candles(t.optionId, '1m', t.entryAt, end).catch(() => [] as LevelBar[]);
    const last = bars.filter(b => b.timestamp + 60_000 <= end).at(-1);
    if (!last) { this.repo.event(now, istDayKey(now), t.underlyingId, 'DATA', `Trade #${t.id} from ${t.tradeDate} is still open and no option candles were found to close it.`); return; }
    this.closeTrade(t, s, last.timestamp + 60_000, last.close, null, 'DAY_END');
  }

  summary(): AutoPaperSummary {
    const closed = this.repo.closed();
    const nets = closed.map(t => t.net ?? 0), wins = nets.filter(n => n > 0), losses = nets.filter(n => n <= 0);
    const gw = wins.reduce((a, b) => a + b, 0), gl = -losses.reduce((a, b) => a + b, 0), net = gw - gl;
    let peak = 0, eq = 0, dd = 0; for (const n of nets) { eq += n; peak = Math.max(peak, eq); dd = Math.max(dd, peak - eq); }
    return { trades: closed.length, wins: wins.length, winRate: closed.length ? wins.length / closed.length : null, profitFactor: gl > 0 ? gw / gl : null,
      net, expectancy: closed.length ? net / closed.length : null, maxDrawdown: dd, paperDays: this.repo.paperDays() };
  }

  status(now = Date.now()): AutoPaperStatus {
    const s = effective(this.repo.settings(), now), today = istDayKey(now), session = isRegularSession(now);
    const closedToday = this.repo.tradesOn(today).filter(t => t.status === 'CLOSED');
    const summary = this.summary();
    const gates = evaluateGates(null, { tradingDays: summary.paperDays, expectancy: summary.expectancy });
    const study = 'This setup was studied on all of 2021-11 → 2026-11 (87 trades, PF 1.26; 2021-11 → 2024-09 PF 0.71). No unseen data is left: the PAPER period is the new unseen test.';
    gates.checks = gates.checks.map((c, i) => i < 4 ? { ...c, ok: false, detail: i === 0 ? study : 'Not met (see above)' } : c);
    gates.open = false;
    return {
      mode: 'PAPER', realOrders: false, settings: this.repo.settings(), session, running: s.enabled && session && s.underlyings.length > 0,
      today: { date: today, trades: this.repo.tradesOn(today).length, net: closedToday.reduce((a, t) => a + (t.net ?? 0), 0), lossStreak: lossStreak(closedToday), blocked: this.blocked(s, today) },
      underlyings: s.underlyings.map(id => {
        const c = this.ctx.get(id), t = this.deps.tick(id);
        return { underlyingId: id, name: this.deps.name(id), lastPrice: t?.lastTradePricePaise ?? null, stale: !t || isTickStale(t, now),
          bands: c?.date === today ? c.bands : [], lastEvaluated: c?.date === today ? c.lastEvaluated : null, setupsToday: c?.date === today ? c.setups : [],
          note: c?.date === today ? c.note : session ? 'Preparing today\'s levels…' : 'Market closed — levels are prepared at the next session.' };
      }),
      open: this.repo.openTrades().map(t => {
        const o = this.deps.tick(t.optionId); const ltp = o?.lastTradePricePaise ?? null;
        return { ...t, ltp, unrealised: ltp == null ? null : (ltp - t.entryPrice) / 100 * t.qty };
      }),
      summary, gates, rules: RULES
    };
  }

  /**
   * The setup on any underlying right now: bands, setups so far today, a pin waiting for its confirmation candle and the
   * nearest buy / sell zones. Same rules and data as the engine, closed candles only. Shown in the paper terminal; never traded.
   */
  async live(id: number, now = Date.now()): Promise<SetupLive> {
    const s = this.repo.settings(), dayOpen = istTimeOnDay(now, '09:15');
    const k = Math.floor((now - dayOpen) / FIVE), lastClose = k >= 1 ? dayOpen + Math.min(k, 75) * FIVE : null;
    const tick = this.deps.tick(id), fresh = !!tick && !isTickStale(tick, now);
    const lastPrice = tick?.lastTradePricePaise ?? null;
    // Recompute once per closed candle (after Sahi had a few seconds to finalise it).
    const key = `${istDayKey(now)}|${lastClose ?? 0}|${lastClose != null && now - lastClose > EVAL_DELAY_MS ? 1 : 0}`;
    let value = this.liveCache.get(id)?.key === key ? this.liveCache.get(id)!.value : null;
    if (!value) {
      const c = await this.context(id, now);
      if (!c.ready) return { underlyingId: id, bands: [], setups: [], pending: null, nearestSupport: null, nearestResistance: null, lastPrice, lastClosed: null, fresh,
        window: { start: s.windowStart, end: s.windowEnd }, note: c.note ?? 'Preparing levels…' };
      const bars = lastClose == null ? [] : (await this.deps.candles(id, '5m', dayOpen, now)).filter(b => b.timestamp >= dayOpen && b.timestamp + FIVE <= now);
      const ws = hhmm(s.windowStart), we = hhmm(s.windowEnd);
      const setups = findSetups(bars, c.bands, { start: s.windowStart, end: '15:00' })
        .map(x => ({ ...x, inWindow: istMinutes(x.decisionAt) >= ws && istMinutes(x.decisionAt) <= we }));
      const pin = pendingPin(bars, c.bands), lastBar = bars.at(-1);
      value = { underlyingId: id, bands: c.bands, setups, pending: pin && lastBar ? { ...pin, decidesAt: lastBar.timestamp + 2 * FIVE } : null,
        nearestSupport: null, nearestResistance: null, lastPrice, lastClosed: lastBar ? lastBar.timestamp + FIVE : null, fresh,
        window: { start: s.windowStart, end: s.windowEnd }, note: c.note };
      this.liveCache.set(id, { key, value });
    }
    const ref = lastPrice ?? value.setups.at(-1)?.ref ?? null;
    const below = ref == null ? [] : value.bands.filter(b => b.hi < ref).sort((a, b) => b.hi - a.hi);
    const above = ref == null ? [] : value.bands.filter(b => b.lo > ref).sort((a, b) => a.lo - b.lo);
    return { ...value, lastPrice, fresh, nearestSupport: below[0] ?? null, nearestResistance: above[0] ?? null };
  }

  trades(limit = 200): AutoPaperTrade[] { return this.repo.recent(limit); }
  events(date: string) { return this.repo.events(date); }
}

/** Settings in force at `now`: a one-day override replaces the entry window end and the trade limit on its date only. */
export function effective(s: AutoPaperSettings, now: number): AutoPaperSettings {
  const o = s.dayOverride;
  return o && o.date === istDayKey(now) ? { ...s, windowEnd: o.windowEnd, maxTradesPerDay: o.maxTradesPerDay } : s;
}

/** Losing trades in a row at the end of the list (net ≤ 0 counts as a loss). */
export function lossStreak(closed: AutoPaperTrade[]): number {
  let n = 0; for (let i = closed.length - 1; i >= 0 && (closed[i].net ?? 0) <= 0; i--) n++;
  return n;
}
