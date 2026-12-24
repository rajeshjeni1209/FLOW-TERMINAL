import { describe, expect, it } from 'vitest';
import type { LevelBar, LiveTick } from '@flow/shared';
import { BreakOiEngine, firstBreak, morningRange, oiAt, oiBuildUp, type BreakOiDeps, type OiPoint } from '../src/breakoi/engine.js';
import type { OptionContract } from '../src/strategy/options.js';

// Synthetic prices test the engine's rules and paper bookkeeping only (CLAUDE.md); they never feed the running app.
const IST = 19_800_000, MIN = 60_000;
const at = (date: string, hhmm: string) => Date.parse(`${date}T${hhmm}:00Z`) - IST;
const bar = (t: number, close: number, high = close): LevelBar => ({ timestamp: t, open: close, high, low: close, close });

/** Index 1-minute bars from 09:15: closes alternate 25,000 / 25,100 until 11:00, then `after` (by minute after 11:00). */
function indexBars(date: string, after: Record<number, number>): LevelBar[] {
  const out: LevelBar[] = [];
  for (let t = at(date, '09:15'), k = 0; t < at(date, '11:00'); t += MIN, k++) out.push(bar(t, k % 2 ? 2_510_000 : 2_500_000));
  for (let m = 0; m < 240; m++) out.push(bar(at(date, '11:00') + m * MIN, after[m] ?? 2_505_000));
  return out;
}

/** Band of 3 strikes; `ceAdd` / `peAdd` = OI added between 09:20 and 11:00 on each contract (base OI 100,000). */
function harness(date: string, o: { after: Record<number, number>; ceAdd: number; peAdd: number; optionBars?: LevelBar[] }) {
  const ticks = new Map<number, LiveTick>();
  const setTick = (id: number, price: number, time: number) => ticks.set(id, { instrumentId: id, exchangeSegment: 0, instrumentType: 0, lastTradePricePaise: price, lastTradeTime: time, receivedAt: time, stale: false });
  const band: OptionContract[] = [2_500_000, 2_505_000, 2_510_000].flatMap((strike, i) => (['CE', 'PE'] as const).map((t, j) =>
    ({ id: 100 + i * 2 + j, symbol: `TEST ${strike / 100} ${t}`, optionType: t, expiry: date, strike, lotSize: 65 })));
  const index = indexBars(date, o.after);
  const deps: BreakOiDeps = {
    candles: async (id, from, to) => (id < 100 ? index : o.optionBars ?? []).filter(b => b.timestamp >= from && b.timestamp <= to),
    oiCandles: async (id, from, to) => {
      const c = band.find(x => x.id === id)!, add = c.optionType === 'CE' ? o.ceAdd : o.peAdd;
      const pts: OiPoint[] = [];
      for (let t = at(date, '09:15'); t <= at(date, '11:00'); t += MIN) pts.push({ timestamp: t, oi: t <= at(date, '09:20') ? 100_000 : 100_000 + add });
      return pts.filter(p => p.timestamp >= from && p.timestamp <= to);
    },
    quote: async () => null,
    tick: id => ticks.get(id),
    pin: async () => undefined,
    contract: async (_u, _at, _spot, type) => band.find(c => c.strike === 2_505_000 && c.optionType === type) ?? null,
    band: async () => band,
    name: () => 'TEST',
    isDerivative: id => id >= 100,
    log: () => undefined
  };
  return { engine: new BreakOiEngine(deps), setTick, peId: 103, ceId: 102 };
}

describe('range-break + OI pure rules', () => {
  it('range, first break, OI lookup and build-up', () => {
    const d = '2026-01-05';
    const bars = indexBars(d, { 5: 2_520_000, 9: 2_480_000 });
    expect(morningRange(bars, at(d, '09:15'), at(d, '11:00'))).toMatchObject({ high: 2_510_000, low: 2_500_000, count: 105 });
    expect(firstBreak(bars, 2_510_000, 2_500_000, at(d, '11:00'), at(d, '14:30'))).toMatchObject({ dir: 'UP', bar: { timestamp: at(d, '11:05') } });
    expect(firstBreak(bars, 2_530_000, 2_500_000, at(d, '11:00'), at(d, '14:30'))).toMatchObject({ dir: 'DOWN' });
    expect(firstBreak(bars, 2_530_000, 2_470_000, at(d, '11:00'), at(d, '14:30'))).toBeNull();
    const pts = [{ timestamp: at(d, '09:05'), oi: 5 }, { timestamp: at(d, '09:18'), oi: 7 }];
    expect(oiAt(pts, at(d, '09:20'))).toBe(7);
    expect(oiAt(pts, at(d, '09:40'))).toBeNull();                         // nothing within 10 minutes
    // PE +30 on 100 each side, CE +10: (30 − 10) / (110 + 130) = 8.33 %
    const b = oiBuildUp([{ type: 'CE', base: 100, cur: 110 }, { type: 'PE', base: 100, cur: 130 }, { type: 'PE', base: null, cur: 50 }])!;
    expect(b.buildUpPct).toBeCloseTo(20 / 240 * 100, 6);
    expect(b).toMatchObject({ used: 2 });
    expect(b.pcr).toBeCloseTo(130 / 110, 6);
    expect(oiBuildUp([{ type: 'CE', base: 1, cur: 1 }])).toBeNull();
  });
});

describe('range-break + OI engine (paper fills only)', () => {
  it('strong put build-up + high break → sells the ATM PE, stops it and books charges', async () => {
    const date = '2026-01-06', u = 1;
    // PE +30,000, CE +5,000 on 3 strikes: (90k − 15k) / (315k + 390k) = 10.6 % ≥ 9 %
    const { engine, setTick, peId } = harness(date, { after: { 5: 2_520_000 }, ceAdd: 5_000, peAdd: 30_000 });
    await engine.updateSettings({ enabled: true, underlyings: [u] }, at(date, '09:00'));

    await engine.tick(at(date, '10:59'));
    expect(engine.status(at(date, '10:59')).underlyings[0].day).toBeNull();     // nothing before the range end

    const t1 = at(date, '11:00') + 5_000;
    setTick(u, 2_505_000, t1 - 500);
    await engine.tick(t1);
    let day = engine.status(t1).underlyings[0].day!;
    expect(day).toMatchObject({ status: 'WATCHING', rangeHigh: 2_510_000, rangeLow: 2_500_000, contracts: 6 });
    expect(day.buildUpPct!).toBeCloseTo(75_000 / 705_000 * 100, 4);

    const t2 = at(date, '11:06') + 3_000;                                   // the 11:05 candle closed at 11:06
    setTick(u, 2_520_500, t2 - 500); setTick(peId, 10_000, t2 - 500);
    await engine.tick(t2);
    const st = engine.status(t2);
    expect(st.realOrders).toBe(false);
    expect(st.open).toHaveLength(1);
    expect(st.open[0]).toMatchObject({ direction: 'UP', optionType: 'PE', optionId: peId, qty: 65, entryPrice: 9_950, stopPrice: Math.round(9_950 * 1.3) });
    expect(st.underlyings[0].day!.status).toBe('TRADED');

    const t3 = at(date, '12:00');
    setTick(peId, 13_000, t3 - 500);
    await engine.tick(t3);
    const [p] = engine.positions();
    expect(p).toMatchObject({ status: 'CLOSED', exitReason: 'STOP', exitPrice: Math.round(13_000 * 1.005) });
    expect(p.net!).toBeCloseTo(p.gross! - p.charges!, 6);
    expect(p.charges!).toBeGreaterThan(0);
    expect(engine.summary()).toMatchObject({ trades: 1, wins: 0 });

    await engine.tick(at(date, '12:05'));                                   // one trade per day
    expect(engine.positions()).toHaveLength(1);
    expect(engine.events(date).map(e => e.type)).toEqual(expect.arrayContaining(['OI_READ', 'ENTRY', 'EXIT']));
  });

  it('a first break against the OI is not traded', async () => {
    const date = '2026-01-07', u = 2;
    const { engine, setTick } = harness(date, { after: { 3: 2_490_000, 8: 2_520_000 }, ceAdd: 5_000, peAdd: 30_000 });
    await engine.updateSettings({ enabled: true, underlyings: [u] }, at(date, '09:00'));
    setTick(u, 2_505_000, at(date, '11:00'));
    await engine.tick(at(date, '11:00') + 1_000);
    const t = at(date, '11:10');
    setTick(u, 2_520_000, t - 500);
    await engine.tick(t);
    expect(engine.status(t).underlyings[0].day).toMatchObject({ status: 'DISAGREED' });
    expect(engine.status(t).open).toHaveLength(0);
  });

  it('weak OI build-up → no trade that day', async () => {
    const date = '2026-01-08', u = 3;
    const { engine, setTick } = harness(date, { after: { 5: 2_520_000 }, ceAdd: 5_000, peAdd: 8_000 });
    await engine.updateSettings({ enabled: true, underlyings: [u] }, at(date, '09:00'));
    setTick(u, 2_505_000, at(date, '11:00'));
    await engine.tick(at(date, '11:00') + 1_000);
    await engine.tick(at(date, '11:07'));
    expect(engine.status(at(date, '11:07')).underlyings[0].day).toMatchObject({ status: 'NO_SIGNAL' });
    expect(engine.status(at(date, '11:07')).open).toHaveLength(0);
  });

  it('a break first seen more than 3 minutes after its candle closed is not chased', async () => {
    const date = '2026-01-09', u = 4;
    const { engine, setTick } = harness(date, { after: { 5: 2_520_000 }, ceAdd: 5_000, peAdd: 30_000 });
    await engine.updateSettings({ enabled: true, underlyings: [u] }, at(date, '09:00'));
    const t = at(date, '11:20');                                             // engine first runs at 11:20
    setTick(u, 2_520_000, t - 500);
    await engine.tick(t);
    expect(engine.status(t).underlyings[0].day).toMatchObject({ status: 'LATE' });
    expect(engine.status(t).open).toHaveLength(0);
  });

  it('validates settings', async () => {
    const { engine } = harness('2026-01-12', { after: {}, ceAdd: 0, peAdd: 0 });
    await expect(engine.updateSettings({ rangeEnd: '15:00' })).rejects.toThrow(/lastBreak/);
    await expect(engine.updateSettings({ band: 0 })).rejects.toThrow(/band/);
    await expect(engine.updateSettings({ underlyings: [101] })).rejects.toThrow(/cannot be an underlying/);
  });
});
