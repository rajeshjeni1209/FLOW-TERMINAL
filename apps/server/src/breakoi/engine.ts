import {
  istDayKey, istMinutes, istTimeOnDay, isRegularSession, isTickStale,
  type BreakOiDay, type BreakOiExit, type BreakOiPosition, type BreakOiSettings, type BreakOiStatus, type BreakOiSummary, type LevelBar, type LiveTick
} from '@flow/shared';
import { CHARGE_PRESETS, orderCharges } from '../backtest/charges.js';
import type { OptionContract } from '../strategy/options.js';
import { BreakOiRepository } from './repository.js';

const TICK_MS = 5_000;
const MIN = 60_000;
/** A break is entered at most this long after its 1-minute candle closed; later it is logged as LATE, never chased. */
export const ENTRY_GRACE_MS = 3 * MIN;
/** OI is taken from the last 1-minute candle at or before the read time, but no older than this. */
const OI_LOOKBACK_MS = 10 * MIN;
/** Share of band contracts that must have OI at both times for a read to count. */
const MIN_OI_COVERAGE = 0.8;
/** The range needs at least this many closed 1-minute candles. */
const MIN_RANGE_BARS = 30;
const QUOTE_EVERY_MS = 15_000;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const hhmm = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
const rs = (p: number) => (p / 100).toFixed(2);
const pct = (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}%`;
const OPT = CHARGE_PRESETS.OPTIONS;

export interface OiPoint { timestamp: number; oi: number }

export interface BreakOiDeps {
  /** 1-minute candles (paise, ascending open times). */
  candles(instrumentId: number, from: number, to: number): Promise<LevelBar[]>;
  /** 1-minute open interest per candle open time (ascending); only rows with OI > 0. */
  oiCandles(instrumentId: number, from: number, to: number): Promise<OiPoint[]>;
  quote(instrumentId: number): Promise<number | null>;
  tick(instrumentId: number): LiveTick | undefined;
  pin(ids: number[]): Promise<void>;
  /** Nearest-expiry ATM contract from the scrip master. */
  contract(underlyingId: number, at: number, spot: number, type: 'CE' | 'PE'): Promise<OptionContract | null>;
  /** Nearest-expiry CE + PE contracts on the ATM strike and `n` listed strikes either side, from the scrip master. */
  band(underlyingId: number, at: number, spot: number, n: number): Promise<OptionContract[]>;
  name(instrumentId: number): string;
  isDerivative(instrumentId: number): boolean;
  log(msg: string, extra?: Record<string, unknown>): void;
}

/** High / low / last of the closes of the 1-minute candles that closed by `endMs` (the study had minute closes only). */
export function morningRange(bars: LevelBar[], startMs: number, endMs: number): { high: number; low: number; last: number; count: number } | null {
  const closes = bars.filter(b => b.timestamp >= startMs && b.timestamp + MIN <= endMs).map(b => b.close);
  if (!closes.length) return null;
  return { high: Math.max(...closes), low: Math.min(...closes), last: closes.at(-1)!, count: closes.length };
}

/** First candle opening in [fromMs, lastMs] whose close is above `high` (UP) or below `low` (DOWN). */
export function firstBreak(bars: LevelBar[], high: number, low: number, fromMs: number, lastMs: number): { bar: LevelBar; dir: 'UP' | 'DOWN' } | null {
  for (const b of bars) {
    if (b.timestamp < fromMs || b.timestamp > lastMs) continue;
    if (b.close > high) return { bar: b, dir: 'UP' };
    if (b.close < low) return { bar: b, dir: 'DOWN' };
  }
  return null;
}

/** OI of the last candle opening at or before `atMs`, at most OI_LOOKBACK_MS earlier. */
export function oiAt(points: OiPoint[], atMs: number): number | null {
  let v: number | null = null;
  for (const p of points) if (p.timestamp <= atMs && p.timestamp >= atMs - OI_LOOKBACK_MS && p.oi > 0) v = p.oi;
  return v;
}

/**
 * OI build-up over the band: (ΔPE OI − ΔCE OI) / (CE OI + PE OI now) × 100, counting only contracts with OI at both times.
 * Positive = more put OI was added than call OI (read as support → up). PCR = PE OI / CE OI now.
 */
export function oiBuildUp(rows: { type: 'CE' | 'PE'; base: number | null; cur: number | null }[]): { buildUpPct: number; pcr: number; used: number } | null {
  let ce = 0, pe = 0, ce0 = 0, pe0 = 0, used = 0;
  for (const r of rows) {
    if (r.base == null || r.cur == null) continue;
    used++;
    if (r.type === 'CE') { ce += r.cur; ce0 += r.base; } else { pe += r.cur; pe0 += r.base; }
  }
  if (!(ce > 0 && pe > 0)) return null;
  return { buildUpPct: ((pe - pe0) - (ce - ce0)) / (ce + pe) * 100, pcr: pe / ce, used };
}

export const BREAKOI_RULES = [
  'Every trading day (not only expiry days), on each chosen index / stock.',
  'Morning range = highest and lowest 1-minute close from 09:15 until the range end (default 11:00).',
  'At the range end, read OI of the nearest expiry\'s ATM strike and 5 strikes either side (CE + PE), from 1-minute OI candles: build-up = (put OI added − call OI added since 09:20) ÷ total band OI. Positive = puts written (support) → OI points UP; negative → DOWN.',
  'Trade only when |build-up| ≥ 9 % (default). Otherwise no trade that day.',
  'Watch the 1-minute closes until 14:30. The FIRST close outside the range decides: if it breaks the side the OI points to, enter; if it breaks the other side, no trade that day.',
  'Entry right after that candle closes: SELL the ATM option on the break side — up-break → ATM PE, down-break → ATM CE, nearest expiry, 1 lot by default. Not entered more than 3 minutes late, never on stale underlying data.',
  'Stop: buy back when the option price reaches entry × 1.30 (default 30 %), checked on live prices. Otherwise buy back at 15:15.',
  'One trade per instrument per day. Fills: option LTP ± slippage against you, option charges per order. PAPER only — this engine has no order path.'
];

export const BREAKOI_STUDY = 'From the 2026-12-24 combo study on Dhan 1-minute data (NIFTY 2021-11 → 2026-11, SENSEX 2023-05 → 2026-11): with the one threshold of 9 % for both indices, '
  + 'NIFTY PF 1.59 in 2021–24 (288 trades) and 1.35 in 2025–26 (213), SENSEX 1.22 (36) and 1.34 (179); every year above 1; win rate ~50 %. Days where the break went against the OI lost (PF 0.90–0.96). '
  + 'It was the best of 6 OI filters × 2 range times × several exits, so part of that is selection luck — this PAPER run is the unseen test. Differences from the study: the study used minute closes for stops '
  + '(here live prices) and entered at the next minute\'s open. Index direction trades on the same signal did NOT work in 2025–26 (PF ≤ 1.07).';

/**
 * Morning-range break + OI confirmation, selling the break-side ATM option — PAPER only, on live Sahi data (user, 2026-12-24).
 * This class has no execution provider and can never place, modify or cancel an order.
 */
export class BreakOiEngine {
  private repo = new BreakOiRepository();
  private busy = false;
  private timer?: NodeJS.Timeout;
  /** Minute of the last break scan per underlying|date (one candle request per minute). */
  private scanned = new Map<string, number>();
  private breaks = new Map<string, { bar: LevelBar; dir: 'UP' | 'DOWN' }>();
  private waiting = new Map<string, string>();
  private lastQuote = new Map<number, { at: number; price: number | null }>();
  private lastLog = new Map<string, number>();

  constructor(private deps: BreakOiDeps, private fallbackUnderlyings: () => number[] = () => []) {}

  async start(): Promise<void> {
    const s = this.settings();
    const ids = [...(s.enabled ? s.underlyings : []), ...this.repo.openPositions().flatMap(p => [p.underlyingId, p.optionId])];
    if (ids.length) await this.deps.pin(ids).catch(() => undefined);
    this.timer = setInterval(() => { void this.tick(); }, TICK_MS);
    this.timer.unref();
  }

  stop(): void { if (this.timer) clearInterval(this.timer); }

  settings(): BreakOiSettings { return this.repo.settings(this.fallbackUnderlyings); }

  async updateSettings(patch: Partial<BreakOiSettings>, now = Date.now()): Promise<BreakOiSettings> {
    const next = { ...this.settings(), ...patch };
    const errors: string[] = [];
    if (typeof next.enabled !== 'boolean') errors.push('enabled must be true or false');
    if (!Array.isArray(next.underlyings) || next.underlyings.some(id => !Number.isSafeInteger(id) || id <= 0) || next.underlyings.length > 5) errors.push('underlyings must be up to 5 instrument IDs');
    if (!Number.isInteger(next.lots) || next.lots < 1 || next.lots > 10) errors.push('lots must be an integer 1–10');
    if (!Number.isInteger(next.band) || next.band < 1 || next.band > 10) errors.push('band must be an integer 1–10');
    if (!(next.minBuildUpPct >= 0 && next.minBuildUpPct <= 50)) errors.push('minBuildUpPct must be 0–50');
    if (!(next.stopPct >= 5 && next.stopPct <= 200)) errors.push('stopPct must be 5–200');
    if (!(next.slippagePct >= 0 && next.slippagePct <= 5)) errors.push('slippagePct must be 0–5');
    const times = ['baselineTime', 'rangeEnd', 'lastBreak', 'exitTime'] as const;
    for (const k of times) if (!HHMM.test(String(next[k]))) errors.push(`${k} must be HH:MM`);
    if (!errors.length && !(hhmm('09:16') <= hhmm(next.baselineTime) && hhmm(next.baselineTime) < hhmm(next.rangeEnd) && hhmm(next.rangeEnd) - hhmm('09:15') >= MIN_RANGE_BARS
      && hhmm(next.rangeEnd) < hhmm(next.lastBreak) && hhmm(next.lastBreak) < hhmm(next.exitTime) && hhmm(next.exitTime) <= hhmm('15:25')))
      errors.push(`need 09:16 ≤ baselineTime < rangeEnd (≥ ${MIN_RANGE_BARS} min after 09:15) < lastBreak < exitTime ≤ 15:25`);
    const derivatives = (Array.isArray(next.underlyings) ? next.underlyings : []).filter(id => this.deps.isDerivative(id));
    if (derivatives.length) errors.push(`${derivatives.map(id => this.deps.name(id)).join(', ')}: an option / future cannot be an underlying — add the index or stock itself`);
    if (errors.length) throw new Error(errors.join('; '));
    next.underlyings = [...new Set(next.underlyings)];
    this.repo.saveSettings(next);
    this.repo.event(now, istDayKey(now), null, 'SETTINGS', `Settings saved: ${next.enabled ? 'ON' : 'OFF'}, ${next.underlyings.map(id => this.deps.name(id)).join(', ') || 'no instrument'}, range until ${next.rangeEnd}, OI from ${next.baselineTime} on ATM ± ${next.band}, |build-up| ≥ ${next.minBuildUpPct}%, breaks until ${next.lastBreak}, ${next.lots} lot(s), stop ${next.stopPct}%, exit ${next.exitTime}, slippage ${next.slippagePct}%`);
    if (next.enabled && next.underlyings.length) await this.deps.pin(next.underlyings).catch(() => undefined);
    return next;
  }

  /** One engine step (every few seconds). Public for tests. */
  async tick(now = Date.now()): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const s = this.settings(), today = istDayKey(now);
      for (const p of this.repo.openPositions()) if (p.tradeDate < today) await this.closeFromHistory(p, s, now);
      if (!isRegularSession(now)) return;
      for (const p of this.repo.openPositions()) await this.manage(p, s, now);
      if (!s.enabled) return;
      for (const id of s.underlyings) {
        if (this.deps.isDerivative(id)) continue;
        try { await this.step(id, s, now); } catch (error) {
          this.once(`err|${id}`, now, 60_000, () => this.repo.event(now, today, id, 'ERROR', `${this.deps.name(id)}: check failed: ${(error as Error).message} (retrying; logged at most once a minute)`));
        }
      }
    } finally { this.busy = false; }
  }

  private once(key: string, now: number, everyMs: number, fn: () => void): void {
    if (now - (this.lastLog.get(key) ?? -Infinity) < everyMs) return;
    this.lastLog.set(key, now); fn();
  }

  private setDay(day: BreakOiDay, status: BreakOiDay['status'], note: string, now: number, type: string = status): void {
    this.repo.saveDay({ ...day, status, note });
    this.repo.event(now, day.tradeDate, day.underlyingId, type, `${this.deps.name(day.underlyingId)}: ${note}`);
  }

  private async step(id: number, s: BreakOiSettings, now: number): Promise<void> {
    const today = istDayKey(now), key = `${id}|${today}`;
    if (istMinutes(now) < hhmm(s.rangeEnd)) return;
    let day = this.repo.day(id, today);
    if (!day) {
      day = await this.read(id, s, now);
      this.repo.saveDay(day);
      this.repo.event(now, today, id, day.status === 'WATCHING' ? 'OI_READ' : day.status, `${this.deps.name(id)}: ${day.note}`);
    }
    if (day.status !== 'WATCHING' || day.rangeHigh == null || day.rangeLow == null || day.buildUpPct == null) return;

    const rangeEndMs = istTimeOnDay(now, s.rangeEnd), lastMs = istTimeOnDay(now, s.lastBreak), minute = Math.floor(now / MIN);
    let br = this.breaks.get(key);
    if (!br) {
      if (this.scanned.get(key) === minute) return;
      this.scanned.set(key, minute);
      const bars = (await this.deps.candles(id, rangeEndMs, Math.min(now, lastMs + MIN))).filter(b => b.timestamp + MIN <= now);
      br = firstBreak(bars, day.rangeHigh, day.rangeLow, rangeEndMs, lastMs) ?? undefined;
      if (!br) {
        if (now >= lastMs + 2 * MIN) this.setDay(day, 'NO_BREAK', `no 1-minute close outside the range ${rs(day.rangeLow)}–${rs(day.rangeHigh)} by ${s.lastBreak} — no trade today.`, now);
        return;
      }
      this.breaks.set(key, br);
    }
    const bias = day.buildUpPct > 0 ? 'UP' : 'DOWN';
    const breakTime = new Date(br.bar.timestamp + 19_800_000).toISOString().slice(11, 16);
    if (br.dir !== bias) {
      this.setDay(day, 'DISAGREED', `first break was ${br.dir} at ${breakTime} (close ${rs(br.bar.close)}) but OI pointed ${bias} (${pct(day.buildUpPct)}) — no trade today.`, now);
      return;
    }
    if (now - (br.bar.timestamp + MIN) > ENTRY_GRACE_MS) {
      this.setDay(day, 'LATE', `${br.dir} break at ${breakTime} agreed with OI, but no entry within ${ENTRY_GRACE_MS / MIN} minutes of that candle's close — ${this.waiting.get(key) ?? 'the engine was not running then'}. Not chased.`, now);
      return;
    }
    const wait = (why: string) => { this.waiting.set(key, why); };
    const tick = this.deps.tick(id);
    if (!tick || isTickStale(tick, now)) return wait('underlying ticks were stale (no entry on stale data)');
    const spot = tick.lastTradePricePaise, type = br.dir === 'UP' ? 'PE' : 'CE';
    const c = await this.deps.contract(id, now, spot, type);
    if (!c) return wait(`no ATM ${type} in the scrip master`);
    if (!c.lotSize) return wait(`lot size unknown for ${c.symbol ?? c.id}`);
    await this.deps.pin([c.id]).catch(() => undefined);
    const ltp = await this.price(c.id, now, true);
    if (!ltp) return wait(`no price yet for ${c.symbol ?? c.id}`);
    const entryPrice = Math.round(ltp * (1 - s.slippagePct / 100)), stopPrice = Math.round(entryPrice * (1 + s.stopPct / 100)), qty = s.lots * c.lotSize;
    const p = this.repo.open({ underlyingId: id, underlyingName: this.deps.name(id), tradeDate: today, direction: br.dir, buildUpPct: day.buildUpPct, optionId: c.id,
      optionSymbol: c.symbol, optionType: c.optionType, strike: c.strike, expiry: c.expiry, lots: s.lots, lotSize: c.lotSize, qty, indexEntry: spot, entryAt: now, entryPrice, stopPrice });
    this.waiting.delete(key);
    this.setDay(day, 'TRADED', `PAPER SELL #${p.id}: ${qty} × ${c.symbol ?? c.id} @ ${rs(entryPrice)} (stop ${rs(stopPrice)}) — ${br.dir} break at ${breakTime} (close ${rs(br.bar.close)}, range ${rs(day.rangeLow)}–${rs(day.rangeHigh)}) with OI ${pct(day.buildUpPct)}; index ${rs(spot)}, credit ₹${(entryPrice / 100 * qty).toFixed(0)}.`, now, 'ENTRY');
  }

  /** Morning range and OI build-up at the range end (all from closed candles, so nothing after the range end is used). */
  private async read(id: number, s: BreakOiSettings, now: number): Promise<BreakOiDay> {
    const today = istDayKey(now), dayStart = istTimeOnDay(now, '09:15'), rangeEndMs = istTimeOnDay(now, s.rangeEnd), baseMs = istTimeOnDay(now, s.baselineTime);
    const day: BreakOiDay = { underlyingId: id, tradeDate: today, status: 'SKIPPED', rangeHigh: null, rangeLow: null, buildUpPct: null, pcr: null, contracts: 0, note: '' };
    const r = morningRange(await this.deps.candles(id, dayStart, rangeEndMs), dayStart, rangeEndMs);
    if (!r || r.count < MIN_RANGE_BARS) return { ...day, note: `only ${r?.count ?? 0} closed 1-minute candles between 09:15 and ${s.rangeEnd} — no trade today.` };
    Object.assign(day, { rangeHigh: r.high, rangeLow: r.low });
    const contracts = await this.deps.band(id, rangeEndMs - 1, r.last, s.band);
    if (!contracts.length) return { ...day, note: 'no option contracts in the scrip master — no trade today.' };
    const rows: { type: 'CE' | 'PE'; base: number | null; cur: number | null }[] = [];
    for (const c of contracts) {
      const pts = await this.deps.oiCandles(c.id, baseMs - OI_LOOKBACK_MS, rangeEndMs);
      rows.push({ type: c.optionType, base: oiAt(pts, baseMs), cur: oiAt(pts, rangeEndMs - MIN) });
    }
    const b = oiBuildUp(rows);
    day.contracts = contracts.length;
    if (!b || b.used < Math.ceil(contracts.length * MIN_OI_COVERAGE))
      return { ...day, note: `OI at both ${s.baselineTime} and ${s.rangeEnd} for only ${b?.used ?? rows.filter(x => x.base != null && x.cur != null).length} of ${contracts.length} contracts — no trade today.` };
    const strong = Math.abs(b.buildUpPct) >= s.minBuildUpPct, bias = b.buildUpPct > 0 ? 'UP (more put OI added)' : 'DOWN (more call OI added)';
    const strikes = [...new Set(contracts.map(c => c.strike))].sort((x, y) => x - y);
    const head = `range ${s.rangeEnd}: ${rs(r.low)}–${rs(r.high)}; OI ${s.baselineTime}→${s.rangeEnd} on ${b.used} contracts (${contracts[0].expiry}, strikes ${rs(strikes[0])}–${rs(strikes.at(-1)!)}) build-up ${pct(b.buildUpPct)}, PCR ${b.pcr.toFixed(2)} → OI points ${bias}`;
    return { ...day, buildUpPct: b.buildUpPct, pcr: b.pcr, status: strong ? 'WATCHING' : 'NO_SIGNAL',
      note: strong ? `${head}. Strong (≥ ${s.minBuildUpPct}%): watching for the first break until ${s.lastBreak}; only a ${b.buildUpPct > 0 ? 'high' : 'low'} break is traded.`
        : `${head}. Weaker than ${s.minBuildUpPct}% — no trade today.` };
  }

  private async price(id: number, now: number, allowRest = false): Promise<number | null> {
    const t = this.deps.tick(id);
    if (t && !isTickStale(t, now) && t.lastTradePricePaise > 0) return t.lastTradePricePaise;
    const last = this.lastQuote.get(id);
    if (!allowRest && last && now - last.at < QUOTE_EVERY_MS) return last.price;
    const q = await this.deps.quote(id).catch(() => null);
    const price = q && q > 0 ? q : null;
    this.lastQuote.set(id, { at: now, price });
    return price;
  }

  private async manage(p: BreakOiPosition, s: BreakOiSettings, now: number): Promise<void> {
    const timeUp = istMinutes(now) >= hhmm(s.exitTime);
    const px = await this.price(p.optionId, now, timeUp);
    if (px == null) {
      this.once(`px|${p.id}`, now, 60_000, () => this.repo.event(now, p.tradeDate, p.underlyingId, 'DATA', `No price for ${p.optionSymbol ?? p.optionId} — ${timeUp ? 'time exit' : 'stop'} waiting for data (logged at most once a minute).`));
      return;
    }
    if (timeUp) this.close(p, s, now, px, 'TIME');
    else if (px >= p.stopPrice) this.close(p, s, now, px, 'STOP');
  }

  /** Buy back the sold option (fills above the LTP). */
  private close(p: BreakOiPosition, s: BreakOiSettings, at: number, ltp: number, reason: BreakOiExit): void {
    const exitPrice = Math.round(ltp * (1 + s.slippagePct / 100));
    const gross = (p.entryPrice - exitPrice) / 100 * p.qty;
    const charges = orderCharges(OPT, 'SELL', p.entryPrice, p.qty) + orderCharges(OPT, 'BUY', exitPrice, p.qty);
    this.repo.close(p.id, { exitAt: at, exitPrice, exitReason: reason, gross, charges });
    this.repo.event(at, p.tradeDate, p.underlyingId, 'EXIT', `PAPER BUY back ${p.qty} × ${p.optionSymbol ?? p.optionId} @ ${rs(exitPrice)} — ${reason}; net ₹${(gross - charges).toFixed(0)} after ₹${charges.toFixed(0)} charges (#${p.id})`);
  }

  /** A position left open on an earlier day (app was off): closed from that day's 1-minute candles (stop, or gap open above it, else last close by the exit time). */
  private async closeFromHistory(p: BreakOiPosition, s: BreakOiSettings, now: number): Promise<void> {
    const end = istTimeOnDay(p.entryAt, s.exitTime);
    const bars = (await this.deps.candles(p.optionId, p.entryAt, end).catch(() => [] as LevelBar[])).filter(b => b.timestamp > p.entryAt && b.timestamp + MIN <= end);
    if (!bars.length) {
      this.once(`hist|${p.id}`, now, 3_600_000, () => this.repo.event(now, istDayKey(now), p.underlyingId, 'DATA', `#${p.id} from ${p.tradeDate}: no candles found to close ${p.optionSymbol ?? p.optionId}.`));
      return;
    }
    const hit = bars.find(b => b.high >= p.stopPrice);
    if (hit) this.close(p, s, hit.timestamp + MIN, Math.max(hit.open, p.stopPrice), 'STOP');
    else { const last = bars.at(-1)!; this.close(p, s, last.timestamp + MIN, last.close, 'DAY_END'); }
  }

  summary(): BreakOiSummary {
    const nets = this.repo.closedNets(), wins = nets.filter(x => x > 0);
    const gw = wins.reduce((a, b) => a + b, 0), gl = -nets.filter(x => x <= 0).reduce((a, b) => a + b, 0), net = gw - gl;
    let peak = 0, eq = 0, dd = 0; for (const x of nets) { eq += x; peak = Math.max(peak, eq); dd = Math.max(dd, peak - eq); }
    return { trades: nets.length, wins: wins.length, winRate: nets.length ? wins.length / nets.length : null, profitFactor: gl > 0 ? gw / gl : null,
      net, expectancy: nets.length ? net / nets.length : null, maxDrawdown: dd };
  }

  status(now = Date.now()): BreakOiStatus {
    const s = this.settings(), today = istDayKey(now), session = isRegularSession(now);
    const underlyings = s.underlyings.map(id => {
      const t = this.deps.tick(id);
      return { underlyingId: id, name: this.deps.name(id), lastPrice: t?.lastTradePricePaise ?? null, stale: !t || isTickStale(t, now), day: this.repo.day(id, today) };
    });
    const open = this.repo.openPositions().map(p => {
      const ltp = this.deps.tick(p.optionId)?.lastTradePricePaise ?? null;
      return { ...p, ltp, unrealised: ltp == null ? null : (p.entryPrice - ltp) / 100 * p.qty };
    });
    return { mode: 'PAPER', realOrders: false, settings: s, session, running: s.enabled && session && s.underlyings.length > 0, today, underlyings, open,
      summary: this.summary(), rules: BREAKOI_RULES, study: BREAKOI_STUDY };
  }

  positions(limit = 200): BreakOiPosition[] { return this.repo.recent(limit); }
  events(date: string) { return this.repo.events(date); }
}
