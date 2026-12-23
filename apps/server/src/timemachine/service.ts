import { CHARGE_PRESETS, roundTripCharges } from '../backtest/charges.js';
import { sqliteDb } from '../db/database.js';
import { HttpError } from '../api/http.js';
import type { SahiRestMarketDataProvider } from '../infrastructure/SahiRestMarketDataProvider.js';
import { istDayKey, istMinutes, istTimeOnDay, isRegularSession, type ChargesConfig, type TimeMachineRequest, type TimeMachineResult } from '@flow/shared';
import { LAST_SLOT, history, percentiles, ratioPools, replay, verdict, type Plan, type Session, type SessionBar } from './simulate.js';

const DAY = 86_400_000;
const SESSION_START = 9 * 60 + 15;
const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const minutesOf = (hhmm: string) => { const [h, m] = hhmm.split(':').map(Number); return h! * 60 + m!; };
const hhmmOf = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

type InstrumentRow = { symbol: string | null; instrument_type: string | null; lot_size: number | null };

/** Charges preset and lot from the scrip master; indices have no lot (results in points / R only). */
export function tradeTerms(type: string | null, lotSize: number | null): { preset: ChargesConfig['preset']; lotSize: number | null; note?: string } {
  const t = (type ?? '').toUpperCase();
  const lot = lotSize && lotSize > 0 ? lotSize : null;
  const commodity = t === 'OPTFUT' || t === 'FUTBAS' || t === 'FUTBLN' || t === 'FUTENR' || t === 'FUTCOM';
  const note = commodity ? 'Commodity contract: charges use the equity F&O preset (approximate).' : undefined;
  if (t.startsWith('OPT')) return { preset: 'OPTIONS', lotSize: lot, note };
  if (t.startsWith('FUT')) return { preset: 'FUTURES', lotSize: lot, note };
  if (t === 'STK' || t === 'ETF') return { preset: 'EQUITY_INTRADAY', lotSize: lot ?? 1 };
  return { preset: 'NONE', lotSize: null };
}

/** Groups 5-minute rows into IST sessions (09:15–15:25 bar opens) before `beforeDay`, newest `limit` kept. */
export function toSessions(rows: number[][], beforeDay: string, limit: number): Session[] {
  const byDay = new Map<string, SessionBar[]>();
  for (const r of rows) {
    const time = Number(r[0]);
    const slot = (istMinutes(time) - SESSION_START) / 5;
    if (!Number.isInteger(slot) || slot < 0 || slot > LAST_SLOT) continue;
    const day = istDayKey(time);
    if (day >= beforeDay) continue;
    const bar = { slot, time, open: Number(r[1]), high: Number(r[2]), low: Number(r[3]), close: Number(r[4]) };
    if (!(bar.open > 0 && bar.high > 0 && bar.low > 0 && bar.close > 0)) continue;
    (byDay.get(day) ?? byDay.set(day, []).get(day)!).push(bar);
  }
  return [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)).slice(-limit)
    .map(([date, bars]) => ({ date, bars: bars.sort((a, b) => a.slot - b.slot) }));
}

/** Read-only analysis: Sahi 5-minute candles in, odds out. Never touches orders or the paper ledger. */
export class TimeMachineService {
  constructor(private rest: SahiRestMarketDataProvider) {}

  async run(req: TimeMachineRequest, now = Date.now()): Promise<TimeMachineResult> {
    const { instrumentId, entry, stop, target } = req;
    for (const [name, v] of [['entry', entry], ['stop', stop], ['target', target]] as const) {
      if (!Number.isFinite(v) || v <= 0) throw new HttpError(400, `${name} must be a positive price`);
    }
    const long = target > entry;
    if (target === entry) throw new HttpError(400, 'target must differ from the entry');
    if (long ? !(stop < entry) : !(stop > entry)) throw new HttpError(400, `the stop must be ${long ? 'below' : 'above'} the entry for a ${long ? 'long' : 'short'} plan`);
    const until = req.until ?? '15:15';
    if (!HHMM.test(until) || minutesOf(until) <= SESSION_START || minutesOf(until) > 15 * 60 + 30) throw new HttpError(400, 'until must be HH:MM between 09:20 and 15:30');
    const nowMin = istMinutes(now);
    const defaultEntry = isRegularSession(now) ? hhmmOf(nowMin) : '09:20';
    const entryTime = req.entryTime ?? defaultEntry;
    if (!HHMM.test(entryTime)) throw new HttpError(400, 'entryTime must be HH:MM');
    const entryMin = minutesOf(entryTime);
    if (entryMin < SESSION_START + 5 || entryMin >= minutesOf(until)) throw new HttpError(400, `entryTime must be between 09:20 and before ${until}`);
    const replays = Math.round(req.replays ?? 10_000), seed = Math.round(req.seed ?? 19), limit = Math.round(req.sessions ?? 60), lots = Math.round(req.lots ?? 1);
    if (replays < 1_000 || replays > 20_000) throw new HttpError(400, 'replays must be 1,000–20,000');
    if (limit < 5 || limit > 120) throw new HttpError(400, 'sessions must be 5–120');
    if (lots < 1 || lots > 100) throw new HttpError(400, 'lots must be 1–100');

    const inst = sqliteDb.prepare('SELECT COALESCE(symbol, company_name) AS symbol, instrument_type, lot_size FROM instruments WHERE id=?').get(instrumentId) as InstrumentRow | undefined;
    if (!inst) throw new HttpError(404, 'Instrument not found in the scrip master');
    const terms = tradeTerms(inst.instrument_type, inst.lot_size);

    // Sessions strictly before today (no look-ahead into the day being replayed). ~1.6 calendar days per session.
    const date = istDayKey(now);
    const from = istTimeOnDay(now, '00:00') - Math.ceil(limit * 1.6 + 10) * DAY;
    const res = await this.rest.getCandleRange(instrumentId, '5m', from, istTimeOnDay(now, '00:00') - 1, false, false, 8);
    const sessions = toSessions(res.candles as number[][], date, limit);
    const warnings: string[] = [];
    if (res.hasMore) warnings.push('The provider had more history than was fetched; the pool uses the newest part.');
    if (sessions.length < 20) warnings.push(`Thin history: only ${sessions.length} past session(s) of 5-minute bars for this instrument. Treat the odds as rough.`);
    if (terms.preset === 'OPTIONS') warnings.push('Option premiums change character as expiry nears (theta, gamma): past bars of this contract were further from expiry than today.');
    if (terms.note) warnings.push(terms.note);
    if (terms.lotSize == null) warnings.push('No lot size (index or unknown type): results are in points and R only, without charges.');

    const startSlot = Math.ceil((entryMin - SESSION_START) / 5);
    const lastSlot = Math.min(LAST_SLOT, Math.ceil((minutesOf(until) - SESSION_START) / 5) - 1);
    const plan: Plan = { entry, stop, target, startSlot, lastSlot };
    const pools = ratioPools(sessions);
    const sim = replay(pools, plan, replays, seed);
    if (sim.missingSlots.length) warnings.push(`${sim.missingSlots.length} five-minute slot(s) had no past bars and were skipped in the replays.`);
    const days = history(sessions, plan);

    const risk = Math.abs(entry - stop), rr = Math.abs(target - entry) / risk;
    const rOf = (exit: number) => (long ? exit - entry : entry - exit) / risk;
    const qty = terms.lotSize != null ? terms.lotSize * lots : 0;
    const charges = CHARGE_PRESETS[terms.preset];
    const net = (e: number, x: number) => ((long ? x - e : e - x) / 100) * qty - roundTripCharges(charges, long ? 'BULLISH' : 'BEARISH', e, x, qty);
    const pct = (n: number) => Math.round(n / replays * 1000) / 10;
    const green = sim.outcomeOf.reduce((n, o, i) => n + (o === 'TARGET' || (o === 'OPEN' && rOf(sim.exits[i]!) > 0) ? 1 : 0), 0);
    const mean = (xs: number[]) => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
    const round2 = (n: number) => Math.round(n * 100) / 100;

    return {
      instrumentId, symbol: inst.symbol, direction: long ? 'LONG' : 'SHORT', entry, stop, target,
      rr: round2(rr), breakEvenPct: Math.round(1000 / (1 + rr)) / 10,
      entryTime, until, date, seed, lots, lotSize: terms.lotSize, chargesPreset: terms.preset,
      pool: { sessions: sessions.length, from: sessions[0]?.date ?? null, to: sessions.at(-1)?.date ?? null, bars: sessions.reduce((n, s) => n + s.bars.length, 0) },
      odds: {
        replays, targetFirstPct: pct(sim.outcomes.TARGET), stopFirstPct: pct(sim.outcomes.STOP), openAtClosePct: pct(sim.outcomes.OPEN), greenPct: pct(green),
        avgR: round2(mean(sim.exits.map(rOf))),
        exitPercentiles: percentiles(sim.exits, [5, 25, 50, 75, 95]) as [number, number, number, number, number],
        avgNetRupees: qty ? round2(mean(sim.exits.map(x => net(entry, x)))) : null
      },
      history: {
        days,
        target: days.filter(d => d.outcome === 'TARGET').length, stop: days.filter(d => d.outcome === 'STOP').length, open: days.filter(d => d.outcome === 'OPEN').length,
        avgR: round2(mean(days.map(d => d.r))),
        netRupees: qty ? round2(days.reduce((s, d) => s + net(d.entry, d.exit), 0)) : null
      },
      verdict: verdict(sim.outcomes.TARGET, sim.outcomes.STOP, rr),
      warnings
    };
  }
}
