import {
  istDayKey, istMinutes, istTimeOnDay, isRegularSession, isTickStale,
  type LevelBar, type LiveTick, type StraddleLeg, type StraddleLegExit, type StraddlePosition, type StraddleSettings, type StraddleStatus, type StraddleSummary,
  type StraddleVariant
} from '@flow/shared';
import { CHARGE_PRESETS, orderCharges } from '../backtest/charges.js';
import type { OptionContract } from '../strategy/options.js';
import { StraddleRepository } from './repository.js';

const TICK_MS = 5_000;
/** Entries are tried for this many minutes after the entry time (fresh data / prices); after that the day is skipped. */
export const ENTRY_GRACE_MIN = 10;
/** With stale option ticks, fall back to a REST quote at most this often per leg. */
const QUOTE_EVERY_MS = 15_000;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const hhmm = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
const rs = (p: number) => (p / 100).toFixed(2);
const OPT = CHARGE_PRESETS.OPTIONS;

export interface StraddleDeps {
  /** Candles (paise, ascending open times). */
  candles(instrumentId: number, size: '1m', from: number, to: number): Promise<LevelBar[]>;
  /** REST last traded price (paise) or null. */
  quote(instrumentId: number): Promise<number | null>;
  tick(instrumentId: number): LiveTick | undefined;
  pin(ids: number[]): Promise<void>;
  /** Nearest-expiry ATM contract from the scrip master. */
  contract(underlyingId: number, at: number, spot: number, type: 'CE' | 'PE'): Promise<OptionContract | null>;
  /** Nearest-expiry contract `steps` listed strikes OTM from the ATM (CE above, PE below), from the scrip master. */
  wingContract(underlyingId: number, at: number, spot: number, type: 'CE' | 'PE', steps: number): Promise<OptionContract | null>;
  /** Nearest expiry (YYYY-MM-DD) still tradable at `at`, from the scrip master; null when the underlying has no options. */
  nearestExpiry(underlyingId: number, at: number): Promise<string | null>;
  name(instrumentId: number): string;
  isDerivative(instrumentId: number): boolean;
  log(msg: string, extra?: Record<string, unknown>): void;
}

export const STRADDLE_RULES = [
  'Only on the underlying\'s expiry day — the nearest expiry in Sahi\'s scrip master is today.',
  'At the entry time (default 09:20): with fresh underlying ticks, SELL the ATM CE and the ATM PE of today\'s expiry, same strike, 1 lot each by default.',
  'Each leg has its own stop: buy it back when its price reaches entry × (1 + stop %) (default 30 %), checked on live option prices like a stop order.',
  'Wings (default ±8 strikes, 0 = none): at the same time BUY an OTM CE that many listed strikes above and an OTM PE that many below, same expiry and quantity. They cap the loss in a gap and cut margin. No wing price → no entry (never enters unhedged when wings are set).',
  'When a short leg stops, the wing on its side is sold at the same time (the study showed holding it on loses more).',
  'Whatever is still open is closed at the exit time (default 15:15).',
  'One straddle per underlying per day. Stale underlying data → no entry; if no entry is possible within 10 minutes the day is skipped.',
  'Fills: option LTP ± slippage against you (sell lower, buy higher), option charges per order. PAPER only. The results also show the same straddles counted without their wings.',
  'Variant B (second paper test, default on): on the same expiry days it also sells a strangle — the CE and PE the set number of listed strikes OTM (default ±1) — at its own entry time (default 11:00) with its own leg stop (default 30 %); wings, lots, exit time and slippage are shared. Its positions and results are kept apart from the main rule.'
];

/** What a variant trades: entry time, leg stop and how many listed strikes OTM the sold legs are (0 = ATM straddle). */
const variantRule = (s: StraddleSettings, v: StraddleVariant) => v === 'A'
  ? { entryTime: s.entryTime, stopPct: s.stopPct, offset: 0, label: '' }
  : { entryTime: s.variantB.entryTime, stopPct: s.variantB.stopPct, offset: s.variantB.strikeOffset, label: `[B ${s.variantB.entryTime} ${s.variantB.strikeOffset ? `strangle ±${s.variantB.strikeOffset}` : 'straddle'}] ` };
const tag = (p: { variant: StraddleVariant }) => p.variant === 'B' ? ' [B]' : '';

export const STRADDLE_STUDY = 'Studied on 2021-11 → 2026-11 minute data (re-run 2026-12-19, 30 % stop): NIFTY 260 expiry days PF 1.68, SENSEX 175 PF 1.87, every year above 1. With ±8 wings sold on the leg stop: NIFTY PF 1.42, SENSEX 1.56, every year above 1 (wings cost ~40 % of the edge). '
  + 'All of that data has been seen, so this PAPER run is the new unseen test. Differences from the study: expiry days here are the real scrip-master dates (the study estimated them), '
  + 'and stops are checked on live prices (the study only had minute closes). Without wings, short options can lose far more than one stop in a fast gap; margin is not checked.';

export const STRADDLE_STUDY_B = ' Variant B comes from the straddle grid of 2026-12-24 (same minute data, no wings, expiry days inferred): 11:00 strangle ±1, 30 % leg stop — NIFTY PF 2.01 (every year ≥ 1.55), SENSEX PF 1.75 (but 1.40 in 2025, 1.11 in 2026). '
  + 'It was the best of 90 combinations per index, so part of that edge is selection luck; this PAPER run next to the main rule is its unseen test.';

/**
 * Expiry-day short straddle traded automatically in PAPER mode on live Sahi data (user, 2026-12-19).
 * Paper fills only: this class has no execution provider and can never place, modify or cancel an order.
 */
export class StraddleEngine {
  private repo = new StraddleRepository();
  private busy = false;
  private timer?: NodeJS.Timeout;
  /** Variant|underlying|date keys decided for today (entered, not an expiry day, or skipped). */
  private handled = new Set<string>();
  /** Latest reason an entry could not be made yet, per variant|underlying (logged once when the entry window ends). */
  private waiting = new Map<string, string>();
  private lastQuote = new Map<number, { at: number; price: number | null }>();
  private lastLog = new Map<string, number>();

  constructor(private deps: StraddleDeps) {}

  async start(): Promise<void> {
    const s = this.repo.settings();
    const ids = [...(s.enabled ? s.underlyings : []), ...this.repo.openPositions().flatMap(p => [p.underlyingId, ...p.legs.map(l => l.optionId)])];
    if (ids.length) await this.deps.pin(ids).catch(() => undefined);
    this.timer = setInterval(() => { void this.tick(); }, TICK_MS);
    this.timer.unref();
  }

  stop(): void { if (this.timer) clearInterval(this.timer); }

  settings(): StraddleSettings { return this.repo.settings(); }

  async updateSettings(patch: Partial<StraddleSettings>, now = Date.now()): Promise<StraddleSettings> {
    const cur = this.repo.settings();
    const next = { ...cur, ...patch, variantB: { ...cur.variantB, ...(patch.variantB ?? {}) } };
    const errors: string[] = [];
    const b = next.variantB;
    if (typeof b.enabled !== 'boolean') errors.push('variantB.enabled must be true or false');
    if (!Number.isInteger(b.strikeOffset) || b.strikeOffset < 0 || b.strikeOffset > 10) errors.push('variantB.strikeOffset must be an integer 0–10 (0 = ATM straddle)');
    if (!(b.stopPct >= 5 && b.stopPct <= 200)) errors.push('variantB.stopPct must be 5–200');
    if (!HHMM.test(String(b.entryTime))) errors.push('variantB.entryTime must be HH:MM');
    else if (HHMM.test(String(next.exitTime)) && !(hhmm(b.entryTime) >= hhmm('09:16') && hhmm(b.entryTime) + ENTRY_GRACE_MIN < hhmm(next.exitTime)))
      errors.push(`variant B needs 09:16 ≤ entryTime and entryTime + ${ENTRY_GRACE_MIN} min < exitTime`);
    if (Number.isInteger(next.wingSteps) && next.wingSteps > 0 && Number.isInteger(b.strikeOffset) && b.strikeOffset >= next.wingSteps)
      errors.push('variant B: the wings must be further OTM than the sold strikes (wingSteps > strikeOffset)');
    if (typeof next.enabled !== 'boolean') errors.push('enabled must be true or false');
    if (!Array.isArray(next.underlyings) || next.underlyings.some(id => !Number.isSafeInteger(id) || id <= 0) || next.underlyings.length > 5) errors.push('underlyings must be up to 5 instrument IDs');
    if (!Number.isInteger(next.lots) || next.lots < 1 || next.lots > 10) errors.push('lots must be an integer 1–10');
    if (!(next.stopPct >= 5 && next.stopPct <= 200)) errors.push('stopPct must be 5–200');
    if (!(next.slippagePct >= 0 && next.slippagePct <= 5)) errors.push('slippagePct must be 0–5');
    if (!Number.isInteger(next.wingSteps) || next.wingSteps < 0 || next.wingSteps > 20) errors.push('wingSteps must be an integer 0–20 (0 = no wings)');
    for (const k of ['entryTime', 'exitTime'] as const) if (!HHMM.test(String(next[k]))) errors.push(`${k} must be HH:MM`);
    if (!errors.length && !(hhmm(next.entryTime) >= hhmm('09:16') && hhmm(next.entryTime) + ENTRY_GRACE_MIN < hhmm(next.exitTime) && hhmm(next.exitTime) <= hhmm('15:25')))
      errors.push(`need 09:16 ≤ entryTime, entryTime + ${ENTRY_GRACE_MIN} min < exitTime ≤ 15:25`);
    const derivatives = (Array.isArray(next.underlyings) ? next.underlyings : []).filter(id => this.deps.isDerivative(id));
    if (derivatives.length) errors.push(`${derivatives.map(id => this.deps.name(id)).join(', ')}: an option / future cannot be an underlying — add the index or stock itself`);
    if (errors.length) throw new Error(errors.join('; '));
    next.underlyings = [...new Set(next.underlyings)];
    this.repo.saveSettings(next);
    this.repo.event(now, istDayKey(now), null, 'SETTINGS', `Settings saved: ${next.enabled ? 'ON' : 'OFF'}, ${next.underlyings.map(id => this.deps.name(id)).join(', ') || 'no instrument'}, ${next.lots} lot(s), stop ${next.stopPct}% per leg, ${next.wingSteps ? `wings ±${next.wingSteps} strikes` : 'no wings'}, entry ${next.entryTime}, exit ${next.exitTime}, slippage ${next.slippagePct}%; variant B ${b.enabled ? `ON: ${b.entryTime} ${b.strikeOffset ? `strangle ±${b.strikeOffset}` : 'straddle'}, stop ${b.stopPct}%` : 'OFF'}`);
    if (next.enabled && next.underlyings.length) await this.deps.pin(next.underlyings).catch(() => undefined);
    return next;
  }

  /** One engine step (every few seconds). Public for tests. */
  async tick(now = Date.now()): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const s = this.repo.settings(), today = istDayKey(now);
      for (const p of this.repo.openPositions()) if (p.tradeDate < today) await this.closeFromHistory(p, s, now);
      if (!isRegularSession(now)) return;
      // Open positions are always managed, even after the engine is switched off.
      for (const p of this.repo.openPositions()) await this.manage(p, s, now);
      if (!s.enabled) return;
      for (const id of s.underlyings) {
        if (this.deps.isDerivative(id)) continue;
        for (const v of (s.variantB.enabled ? ['A', 'B'] : ['A']) as StraddleVariant[]) {
          try { await this.tryEnter(id, s, now, v); } catch (error) {
            this.once(`err|${v}|${id}`, now, 60_000, () => this.repo.event(now, today, id, 'ERROR', `${variantRule(s, v).label}Entry check failed: ${(error as Error).message} (retrying; logged at most once a minute)`));
          }
        }
      }
    } finally { this.busy = false; }
  }

  private once(key: string, now: number, everyMs: number, fn: () => void): void {
    if (now - (this.lastLog.get(key) ?? -Infinity) < everyMs) return;
    this.lastLog.set(key, now); fn();
  }

  private async tryEnter(id: number, s: StraddleSettings, now: number, variant: StraddleVariant = 'A'): Promise<void> {
    const today = istDayKey(now), key = `${variant}|${id}|${today}`, wkey = `${variant}|${id}`, name = this.deps.name(id);
    const rule = variantRule(s, variant);
    if (this.handled.has(key)) return;
    if (this.repo.positionOn(id, today, variant)) { this.handled.add(key); return; }
    const m = istMinutes(now), start = hhmm(rule.entryTime);
    if (m < start) return;
    const expiry = await this.deps.nearestExpiry(id, now);
    if (expiry !== today) {
      this.handled.add(key);
      // Logged once per day by the main rule; variant B follows the same expiry calendar silently.
      if (variant === 'A') this.repo.event(now, today, id, 'NOT_EXPIRY', `${name}: not an expiry day (nearest expiry ${expiry ?? 'unknown'}) — no straddle today.`);
      return;
    }
    if (m >= start + ENTRY_GRACE_MIN || m >= hhmm(s.exitTime)) {
      this.handled.add(key);
      this.repo.event(now, today, id, 'SKIPPED', `${rule.label}${name} expiry day: no entry between ${rule.entryTime} and ${ENTRY_GRACE_MIN} minutes later — ${this.waiting.get(wkey) ?? 'the engine was not running then'}. Not entered late.`);
      return;
    }
    const wait = (why: string) => { this.waiting.set(wkey, why); };
    const tick = this.deps.tick(id);
    if (!tick || isTickStale(tick, now)) return wait('underlying ticks were stale (no entry on stale data)');
    const spot = tick.lastTradePricePaise;
    const pick = (type: 'CE' | 'PE') => rule.offset > 0 ? this.deps.wingContract(id, now, spot, type, rule.offset) : this.deps.contract(id, now, spot, type);
    const [ce, pe] = await Promise.all([pick('CE'), pick('PE')]);
    if (!ce || !pe) return wait(rule.offset ? `no CE / PE ${rule.offset} listed strike(s) OTM for today's expiry in the scrip master` : 'no ATM CE / PE for today\'s expiry in the scrip master');
    if (ce.expiry !== today || pe.expiry !== today) return wait(`nearest contracts expire ${ce.expiry} / ${pe.expiry}, not today`);
    if (rule.offset === 0 && ce.strike !== pe.strike) return wait(`ATM CE strike ${rs(ce.strike)} ≠ PE strike ${rs(pe.strike)}`);
    if (rule.offset > 0 && !(ce.strike > pe.strike)) return wait(`strangle CE strike ${rs(ce.strike)} is not above PE strike ${rs(pe.strike)}`);
    if (!ce.lotSize || ce.lotSize !== pe.lotSize) return wait('lot size unknown or different between the legs');
    let wings: OptionContract[] = [];
    if (s.wingSteps > 0) {
      const [wc, wp] = await Promise.all([this.deps.wingContract(id, now, spot, 'CE', s.wingSteps), this.deps.wingContract(id, now, spot, 'PE', s.wingSteps)]);
      if (!wc || !wp) return wait(`no listed strike ${s.wingSteps} steps OTM for the ${!wc ? 'CE' : 'PE'} wing (not entered without wings)`);
      if (wc.expiry !== today || wp.expiry !== today || wc.lotSize !== ce.lotSize || wp.lotSize !== ce.lotSize) return wait('wing contracts differ from the sold legs in expiry or lot size');
      wings = [wc, wp];
    }
    const contracts = [ce, pe, ...wings];
    await this.deps.pin(contracts.map(c => c.id)).catch(() => undefined);
    const prices = await Promise.all(contracts.map(c => this.price(c.id, now, true)));
    const missing = contracts.find((_, i) => !prices[i]);
    if (missing) return wait(`no price yet for ${missing.symbol ?? missing.id}`);
    const qty = s.lots * ce.lotSize;
    const shortLeg = (c: OptionContract, ltp: number) => {
      const entryPrice = Math.round(ltp * (1 - s.slippagePct / 100));
      return { optionId: c.id, optionSymbol: c.symbol, optionType: c.optionType, role: 'SHORT' as const, strike: c.strike, entryPrice, stopPrice: Math.round(entryPrice * (1 + rule.stopPct / 100)) };
    };
    const wingLeg = (c: OptionContract, ltp: number) =>
      ({ optionId: c.id, optionSymbol: c.symbol, optionType: c.optionType, role: 'WING' as const, strike: c.strike, entryPrice: Math.round(ltp * (1 + s.slippagePct / 100)), stopPrice: 0 });
    const legs = [shortLeg(ce, prices[0]!), shortLeg(pe, prices[1]!), ...wings.map((w, i) => wingLeg(w, prices[2 + i]!))];
    const p = this.repo.open({ variant, underlyingId: id, underlyingName: name, tradeDate: today, expiry, lots: s.lots, lotSize: ce.lotSize, qty, entryAt: now, indexEntry: spot }, legs);
    this.handled.add(key); this.waiting.delete(wkey);
    const credit = (legs[0].entryPrice + legs[1].entryPrice) / 100 * qty, wingCost = legs.slice(2).reduce((a, l) => a + l.entryPrice, 0) / 100 * qty;
    this.repo.event(now, today, id, 'ENTRY', `${rule.label}PAPER SELL ${rule.offset ? 'strangle' : 'straddle'} #${p.id}:${legs.slice(0, 2).map(l => `${qty} × ${l.optionSymbol ?? l.optionId} @ ${rs(l.entryPrice)} (stop ${rs(l.stopPrice)})`).join(' + ')}`
      + (wings.length ? `; BUY wings ${legs.slice(2).map(l => `${qty} × ${l.optionSymbol ?? l.optionId} @ ${rs(l.entryPrice)}`).join(' + ')}` : '')
      + ` — ${name} at ${rs(spot)}, credit ₹${credit.toFixed(0)}${wings.length ? `, wings cost ₹${wingCost.toFixed(0)}, net credit ₹${(credit - wingCost).toFixed(0)}` : ''}`);
  }

  /** Option price in paise: fresh tick, else (when `allowRest` or every QUOTE_EVERY_MS) a REST quote. */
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

  private async manage(p: StraddlePosition, s: StraddleSettings, now: number): Promise<void> {
    const timeUp = istMinutes(now) >= hhmm(s.exitTime);
    for (const l of p.legs.filter(x => x.status === 'OPEN' && x.role === 'SHORT')) {
      const px = await this.price(l.optionId, now, timeUp);
      if (px == null) {
        this.once(`px|${l.id}`, now, 60_000, () => this.repo.event(now, p.tradeDate, p.underlyingId, 'DATA', `No price for ${l.optionSymbol ?? l.optionId} — ${timeUp ? 'time exit' : 'stop'} waiting for data (logged at most once a minute).`));
        continue;
      }
      if (timeUp) this.closeLeg(p, l, s, now, px, 'TIME');
      else if (px >= l.stopPrice) this.closeLeg(p, l, s, now, px, 'STOP');
    }
    // Wings: sold with their side's stop (same step), else at the exit time.
    const fresh = this.repo.position(p.id) ?? p;
    for (const w of fresh.legs.filter(x => x.status === 'OPEN' && x.role === 'WING')) {
      const sideStopped = fresh.legs.some(x => x.role === 'SHORT' && x.optionType === w.optionType && x.status === 'CLOSED' && x.exitReason === 'STOP');
      if (!timeUp && !sideStopped) continue;
      const px = await this.price(w.optionId, now, true);
      if (px == null) {
        this.once(`px|${w.id}`, now, 60_000, () => this.repo.event(now, p.tradeDate, p.underlyingId, 'DATA', `No price for wing ${w.optionSymbol ?? w.optionId} — exit waiting for data (logged at most once a minute).`));
        continue;
      }
      this.closeLeg(p, w, s, now, px, sideStopped ? 'LEG_STOP' : 'TIME');
    }
    this.finish(p.id, now);
  }

  /** A short leg is bought back (fills above the LTP); a wing is sold (fills below). */
  private closeLeg(p: StraddlePosition, l: StraddleLeg, s: StraddleSettings, at: number, ltp: number, reason: StraddleLegExit): void {
    const wing = l.role === 'WING';
    const exitPrice = Math.round(ltp * (1 + (wing ? -1 : 1) * s.slippagePct / 100));
    const gross = (wing ? exitPrice - l.entryPrice : l.entryPrice - exitPrice) / 100 * p.qty;
    const charges = wing ? orderCharges(OPT, 'BUY', l.entryPrice, p.qty) + orderCharges(OPT, 'SELL', exitPrice, p.qty)
      : orderCharges(OPT, 'SELL', l.entryPrice, p.qty) + orderCharges(OPT, 'BUY', exitPrice, p.qty);
    this.repo.closeLeg(l.id, { exitAt: at, exitPrice, exitReason: reason, gross, charges });
    this.repo.event(at, p.tradeDate, p.underlyingId, 'EXIT', `${wing ? 'PAPER SELL wing' : 'PAPER BUY back'} ${p.qty} × ${l.optionSymbol ?? l.optionId} @ ${rs(exitPrice)} — ${reason}; leg ₹${(gross - charges).toFixed(0)} after ₹${charges.toFixed(0)} charges (straddle #${p.id}${tag(p)})`);
  }

  /** Closes the position once both legs are closed. */
  private finish(id: number, now: number): void {
    const p = this.repo.position(id);
    if (!p || p.status !== 'OPEN' || p.legs.some(l => l.status === 'OPEN')) return;
    const gross = p.legs.reduce((a, l) => a + (l.gross ?? 0), 0), charges = p.legs.reduce((a, l) => a + (l.charges ?? 0), 0), net = gross - charges;
    const exitAt = Math.max(...p.legs.map(l => l.exitAt ?? now));
    this.repo.closePosition(id, { exitAt, gross, charges, net });
    this.repo.event(now, p.tradeDate, p.underlyingId, 'CLOSED', `Straddle #${id}${tag(p)} closed: net ₹${net.toFixed(0)} (gross ₹${gross.toFixed(0)}, charges ₹${charges.toFixed(0)})`);
  }

  /**
   * A position left open on an earlier day (app was off): each open leg is closed from that day's 1-minute candles —
   * at the stop (or the bar's open if it gapped above) on the first bar whose high reached it, else at the last close by the exit time.
   */
  private async closeFromHistory(p: StraddlePosition, s: StraddleSettings, now: number): Promise<void> {
    const end = istTimeOnDay(p.entryAt, s.exitTime);
    for (const l of p.legs.filter(x => x.status === 'OPEN' && x.role === 'SHORT')) {
      const bars = (await this.deps.candles(l.optionId, '1m', p.entryAt, end).catch(() => [] as LevelBar[])).filter(b => b.timestamp > p.entryAt && b.timestamp + 60_000 <= end);
      if (!bars.length) {
        this.once(`hist|${l.id}`, now, 3_600_000, () => this.repo.event(now, istDayKey(now), p.underlyingId, 'DATA', `Straddle #${p.id} from ${p.tradeDate}: no candles found to close ${l.optionSymbol ?? l.optionId}.`));
        continue;
      }
      const hit = bars.find(b => b.high >= l.stopPrice);
      if (hit) this.closeLeg(p, l, s, hit.timestamp + 60_000, Math.max(hit.open, l.stopPrice), 'STOP');
      else { const last = bars.at(-1)!; this.closeLeg(p, l, s, last.timestamp + 60_000, last.close, 'DAY_END'); }
    }
    // Wings: at the close of the minute their side stopped, else the last close by the exit time.
    const fresh = this.repo.position(p.id) ?? p;
    for (const w of fresh.legs.filter(x => x.status === 'OPEN' && x.role === 'WING')) {
      const stop = fresh.legs.find(x => x.role === 'SHORT' && x.optionType === w.optionType && x.exitReason === 'STOP');
      const bars = (await this.deps.candles(w.optionId, '1m', p.entryAt, end).catch(() => [] as LevelBar[])).filter(b => b.timestamp > p.entryAt && b.timestamp + 60_000 <= end);
      const bar = stop?.exitAt != null ? bars.find(b => b.timestamp + 60_000 >= stop.exitAt!) : bars.at(-1);
      if (!bar) {
        this.once(`hist|${w.id}`, now, 3_600_000, () => this.repo.event(now, istDayKey(now), p.underlyingId, 'DATA', `Straddle #${p.id} from ${p.tradeDate}: no candles found to close wing ${w.optionSymbol ?? w.optionId}.`));
        continue;
      }
      this.closeLeg(p, w, s, bar.timestamp + 60_000, bar.close, stop ? 'LEG_STOP' : 'DAY_END');
    }
    this.finish(p.id, now);
  }

  summary(variant: StraddleVariant = 'A'): StraddleSummary {
    const nets = this.repo.closedNets(variant), wins = nets.filter(n => n > 0), losses = nets.filter(n => n <= 0);
    const gw = wins.reduce((a, b) => a + b, 0), gl = -losses.reduce((a, b) => a + b, 0), net = gw - gl;
    let peak = 0, eq = 0, dd = 0; for (const n of nets) { eq += n; peak = Math.max(peak, eq); dd = Math.max(dd, peak - eq); }
    const bare = this.repo.closedShortOnlyNets(variant), bw = bare.filter(n => n > 0).reduce((a, b) => a + b, 0), bl = -bare.filter(n => n <= 0).reduce((a, b) => a + b, 0);
    return { trades: nets.length, wins: wins.length, winRate: nets.length ? wins.length / nets.length : null, profitFactor: gl > 0 ? gw / gl : null,
      net, expectancy: nets.length ? net / nets.length : null, maxDrawdown: dd, netWithoutWings: bw - bl, profitFactorWithoutWings: bl > 0 ? bw / bl : null };
  }

  async status(now = Date.now()): Promise<StraddleStatus> {
    const s = this.repo.settings(), today = istDayKey(now), session = isRegularSession(now);
    const underlyings = await Promise.all(s.underlyings.map(async id => {
      const t = this.deps.tick(id), expiry = await this.deps.nearestExpiry(id, now).catch(() => null);
      const expiryToday = expiry === today;
      const note = !expiry ? 'No options found for this instrument in the scrip master.'
        : expiryToday ? (this.repo.positionOn(id, today) ? 'Expiry day — straddle taken.' : `Expiry day — straddle at ${s.entryTime}.`)
          + (s.variantB.enabled ? (this.repo.positionOn(id, today, 'B') ? ' Variant B taken.' : ` Variant B at ${s.variantB.entryTime}.`) : '')
        : `Next expiry ${expiry} — the straddle runs only on that day.`;
      return { underlyingId: id, name: this.deps.name(id), lastPrice: t?.lastTradePricePaise ?? null, stale: !t || isTickStale(t, now), nearestExpiry: expiry, expiryToday, note };
    }));
    const open = this.repo.openPositions().map(p => {
      const legs = p.legs.map(l => {
        const ltp = l.status === 'OPEN' ? this.deps.tick(l.optionId)?.lastTradePricePaise ?? null : null;
        return { ...l, ltp, unrealised: l.status === 'OPEN' ? (ltp == null ? null : (l.role === 'WING' ? ltp - l.entryPrice : l.entryPrice - ltp) / 100 * p.qty) : (l.gross ?? 0) - (l.charges ?? 0) };
      });
      return { ...p, legs, unrealised: legs.some(l => l.unrealised == null) ? null : legs.reduce((a, l) => a + (l.unrealised ?? 0), 0) };
    });
    return { mode: 'PAPER', realOrders: false, settings: s, session, running: s.enabled && session && s.underlyings.length > 0, today, underlyings, open,
      summary: this.summary('A'), summaryB: this.summary('B'), rules: STRADDLE_RULES, study: STRADDLE_STUDY + STRADDLE_STUDY_B };
  }

  positions(limit = 200): StraddlePosition[] { return this.repo.recent(limit); }
  events(date: string) { return this.repo.events(date); }
}
