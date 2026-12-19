import { describe, expect, it } from 'vitest';
import type { LevelBar, LiveTick } from '@flow/shared';
import { StraddleEngine, type StraddleDeps } from '../src/straddle/engine.js';
import { DEFAULT_STRADDLE_SETTINGS } from '../src/straddle/repository.js';

// Synthetic prices test the engine's rules and paper bookkeeping only (CLAUDE.md); they never feed the running app.
const IST = 19_800_000;
const at = (date: string, hhmm: string) => Date.parse(`${date}T${hhmm}:00Z`) - IST;
const CE = 501, PE = 502, WCE = 503, WPE = 504;

function harness(expiry: string, opts: { bars?: Record<number, LevelBar[]>; noWingStrike?: boolean } = {}) {
  const ticks = new Map<number, LiveTick>();
  const setTick = (id: number, price: number, time: number) => ticks.set(id, { instrumentId: id, exchangeSegment: 0, instrumentType: 0, lastTradePricePaise: price, lastTradeTime: time, receivedAt: time, stale: false });
  const deps: StraddleDeps = {
    candles: async (id, _size, from, to) => (opts.bars?.[id] ?? []).filter(b => b.timestamp >= from && b.timestamp <= to),
    quote: async () => null,
    tick: id => ticks.get(id),
    pin: async () => undefined,
    contract: async (_u, _at, _spot, type) => ({ id: type === 'CE' ? CE : PE, symbol: `TEST 25000 ${type}`, optionType: type, expiry, strike: 2_500_000, lotSize: 65 }),
    wingContract: async (_u, _at, _spot, type, steps) => opts.noWingStrike ? null
      : ({ id: type === 'CE' ? WCE : WPE, symbol: `TEST ${25000 + (type === 'CE' ? 1 : -1) * steps * 50} ${type}`, optionType: type, expiry, strike: 2_500_000 + (type === 'CE' ? 1 : -1) * steps * 5_000, lotSize: 65 }),
    nearestExpiry: async () => expiry,
    name: () => 'TEST',
    isDerivative: id => id === 777,
    log: () => undefined
  };
  return { engine: new StraddleEngine(deps), setTick };
}

describe('expiry-day straddle (paper fills only)', () => {
  it('sells ATM CE + PE at the entry time on expiry day, stops one leg, time-exits the other and books charges', async () => {
    const date = '2026-01-15', u = 1;
    const { engine, setTick } = harness(date);
    await engine.updateSettings({ enabled: true, underlyings: [u], lots: 1, stopPct: 30, entryTime: '09:20', exitTime: '15:15', slippagePct: 0.5, wingSteps: 0 }, at(date, '09:00'));

    const before = at(date, '09:19');
    setTick(u, 2_500_500, before - 500); setTick(CE, 10_000, before - 500); setTick(PE, 9_000, before - 500);
    await engine.tick(before);
    expect((await engine.status(before)).open).toHaveLength(0);           // not before the entry time

    const entry = at(date, '09:20') + 2_000;
    setTick(u, 2_500_500, entry - 500); setTick(CE, 10_000, entry - 500); setTick(PE, 9_000, entry - 500);
    await engine.tick(entry);
    let st = await engine.status(entry);
    expect(st.realOrders).toBe(false);
    expect(st.open).toHaveLength(1);
    const ceLeg = st.open[0].legs.find(l => l.optionType === 'CE')!, peLeg = st.open[0].legs.find(l => l.optionType === 'PE')!;
    expect(ceLeg).toMatchObject({ entryPrice: Math.round(10_000 * 0.995), stopPrice: Math.round(Math.round(10_000 * 0.995) * 1.3), status: 'OPEN' });
    expect(peLeg).toMatchObject({ entryPrice: Math.round(9_000 * 0.995), status: 'OPEN' });
    expect(st.open[0]).toMatchObject({ qty: 65, expiry: date });

    const spike = at(date, '10:05');
    setTick(CE, 13_000, spike - 500); setTick(PE, 6_000, spike - 500);    // CE ≥ 12,935 stop, PE falling
    await engine.tick(spike);
    st = await engine.status(spike);
    expect(st.open[0].legs.find(l => l.optionType === 'CE')).toMatchObject({ status: 'CLOSED', exitReason: 'STOP', exitPrice: Math.round(13_000 * 1.005) });
    expect(st.open[0].legs.find(l => l.optionType === 'PE')!.status).toBe('OPEN');

    const close = at(date, '15:15') + 1_000;
    setTick(u, 2_490_000, close - 500); setTick(PE, 500, close - 500);
    await engine.tick(close);
    st = await engine.status(close);
    expect(st.open).toHaveLength(0);
    const [p] = engine.positions();
    expect(p.status).toBe('CLOSED');
    expect(p.legs.find(l => l.optionType === 'PE')).toMatchObject({ exitReason: 'TIME', exitPrice: Math.round(500 * 1.005) });
    expect(p.net!).toBeCloseTo(p.gross! - p.charges!, 6);
    expect(p.charges!).toBeGreaterThan(0);
    expect(st.summary).toMatchObject({ trades: 1 });
    expect(engine.events(date).map(e => e.type)).toEqual(expect.arrayContaining(['ENTRY', 'EXIT', 'CLOSED']));

    await engine.tick(at(date, '15:20'));                                 // one straddle per day
    expect(engine.positions()).toHaveLength(1);
  });

  it('does nothing on a non-expiry day', async () => {
    const date = '2026-01-13', u = 2;
    const { engine, setTick } = harness('2026-01-15');
    await engine.updateSettings({ enabled: true, underlyings: [u], wingSteps: 0 }, at(date, '09:00'));
    const t = at(date, '09:21');
    setTick(u, 2_500_000, t - 500); setTick(CE, 10_000, t - 500); setTick(PE, 9_000, t - 500);
    await engine.tick(t);
    expect(engine.positions().filter(p => p.tradeDate === date)).toHaveLength(0);
    expect(engine.events(date).some(e => e.type === 'NOT_EXPIRY' && e.message.includes('2026-01-15'))).toBe(true);
  });

  it('never enters on stale underlying data and skips the day once the entry window has passed', async () => {
    const date = '2026-01-22', u = 3;
    const { engine, setTick } = harness(date);
    await engine.updateSettings({ enabled: true, underlyings: [u], wingSteps: 0 }, at(date, '09:00'));
    setTick(u, 2_500_000, at(date, '09:00'));                            // last tick long before the entry
    setTick(CE, 10_000, at(date, '09:21')); setTick(PE, 9_000, at(date, '09:21'));
    await engine.tick(at(date, '09:21'));
    expect(engine.positions().filter(p => p.tradeDate === date)).toHaveLength(0);
    await engine.tick(at(date, '09:31'));
    const skipped = engine.events(date).find(e => e.type === 'SKIPPED');
    expect(skipped?.message).toMatch(/stale/);
    setTick(u, 2_500_000, at(date, '09:40') - 500);                     // fresh again, but too late
    await engine.tick(at(date, '09:40'));
    expect(engine.positions().filter(p => p.tradeDate === date)).toHaveLength(0);
  });

  it('closes a position left open on an earlier day from 1-minute candles (stop on the bar high, else the last close)', async () => {
    const date = '2026-01-29', u = 4;
    const t0 = at(date, '09:20');
    const bar = (t: number, open: number, high: number, low: number, close: number): LevelBar => ({ timestamp: t, open, high, low, close });
    const bars = {
      [CE]: [bar(t0 + 60_000, 10_000, 10_500, 9_800, 10_100), bar(t0 + 120_000, 10_100, 14_000, 10_000, 13_500)],
      [PE]: [bar(t0 + 60_000, 9_000, 9_100, 8_000, 8_200), bar(at(date, '15:14'), 700, 800, 600, 650)]
    };
    const { engine, setTick } = harness(date, { bars });
    await engine.updateSettings({ enabled: true, underlyings: [u], wingSteps: 0 }, at(date, '09:00'));
    setTick(u, 2_500_000, t0 + 1_500); setTick(CE, 10_000, t0 + 1_500); setTick(PE, 9_000, t0 + 1_500);
    await engine.tick(t0 + 2_000);
    expect((await engine.status(t0 + 2_000)).open).toHaveLength(1);

    // The app was off for the rest of the day.
    await engine.tick(at('2026-01-30', '09:00'));                         // next morning, before the session
    const p = engine.positions().find(x => x.tradeDate === date)!;
    expect(p.status).toBe('CLOSED');
    const ce = p.legs.find(l => l.optionType === 'CE')!, pe = p.legs.find(l => l.optionType === 'PE')!;
    expect(ce).toMatchObject({ exitReason: 'STOP', exitPrice: Math.round(Math.max(10_100, ce.stopPrice) * 1.005) });
    expect(pe).toMatchObject({ exitReason: 'DAY_END', exitPrice: Math.round(650 * 1.005) });
  });

  it('rejects invalid settings', async () => {
    const { engine } = harness('2026-01-15');
    await expect(engine.updateSettings({ lots: 0 })).rejects.toThrow(/lots/);
    await expect(engine.updateSettings({ stopPct: 1 })).rejects.toThrow(/stopPct/);
    await expect(engine.updateSettings({ entryTime: '15:10', exitTime: '15:15' })).rejects.toThrow(/entryTime/);
    await expect(engine.updateSettings({ underlyings: [1, 777] })).rejects.toThrow(/cannot be an underlying/);
    await expect(engine.updateSettings({ wingSteps: -1 })).rejects.toThrow(/wingSteps/);
    await expect(engine.updateSettings({ wingSteps: 2.5 })).rejects.toThrow(/wingSteps/);
  });

  it('with wings: buys ±N OTM wings, sells a wing with its side\'s stop, time-exits the rest, and reports the result without wings', async () => {
    const date = '2026-02-05', u = 5;
    const { engine, setTick } = harness(date);
    expect(DEFAULT_STRADDLE_SETTINGS.wingSteps).toBe(8);                 // default = the hedged study's best config
    await engine.updateSettings({ enabled: true, underlyings: [u], lots: 1, stopPct: 30, slippagePct: 0.5, wingSteps: 8 }, at(date, '09:00'));
    const entry = at(date, '09:20') + 2_000;
    setTick(u, 2_500_500, entry - 500); setTick(CE, 10_000, entry - 500); setTick(PE, 9_000, entry - 500); setTick(WCE, 800, entry - 500); setTick(WPE, 700, entry - 500);
    await engine.tick(entry);
    let st = await engine.status(entry);
    expect(st.open).toHaveLength(1);
    const legs = st.open[0].legs;
    expect(legs.map(l => `${l.role} ${l.optionType}`)).toEqual(['SHORT CE', 'SHORT PE', 'WING CE', 'WING PE']);
    expect(legs.find(l => l.role === 'WING' && l.optionType === 'CE')).toMatchObject({ strike: 2_540_000, entryPrice: Math.round(800 * 1.005), stopPrice: 0 });
    expect(legs.find(l => l.role === 'WING' && l.optionType === 'PE')).toMatchObject({ strike: 2_460_000, entryPrice: Math.round(700 * 1.005) });

    const spike = at(date, '10:05');                                       // CE short stops → CE wing sold too
    setTick(CE, 13_000, spike - 500); setTick(PE, 6_000, spike - 500); setTick(WCE, 1_500, spike - 500); setTick(WPE, 300, spike - 500);
    await engine.tick(spike);
    st = await engine.status(spike);
    const leg = (role: string, t: string) => st.open[0].legs.find(l => l.role === role && l.optionType === t)!;
    expect(leg('SHORT', 'CE')).toMatchObject({ status: 'CLOSED', exitReason: 'STOP' });
    expect(leg('WING', 'CE')).toMatchObject({ status: 'CLOSED', exitReason: 'LEG_STOP', exitPrice: Math.round(1_500 * 0.995) });
    expect(leg('WING', 'CE').unrealised!).toBeGreaterThan(0);
    expect(leg('SHORT', 'PE').status).toBe('OPEN');
    expect(leg('WING', 'PE').status).toBe('OPEN');                        // PE side did not stop

    const close = at(date, '15:15') + 1_000;
    setTick(u, 2_490_000, close - 500); setTick(PE, 500, close - 500); setTick(WPE, 50, close - 500);
    await engine.tick(close);
    const [p] = engine.positions().filter(x => x.tradeDate === date);
    expect(p.status).toBe('CLOSED');
    expect(p.legs.find(l => l.role === 'WING' && l.optionType === 'PE')).toMatchObject({ exitReason: 'TIME', exitPrice: Math.round(50 * 0.995) });
    const short = p.legs.filter(l => l.role === 'SHORT').reduce((a, l) => a + l.gross! - l.charges!, 0);
    const wings = p.legs.filter(l => l.role === 'WING').reduce((a, l) => a + l.gross! - l.charges!, 0);
    expect(p.net!).toBeCloseTo(short + wings, 6);
    const sum = (await engine.status(close)).summary;
    expect(sum.netWithoutWings - sum.net).toBeCloseTo(-wings, 6);         // all closed straddles: with vs without wings
  });

  it('with wings set but no wing strike listed, it does not enter unhedged', async () => {
    const date = '2026-02-12', u = 6;
    const { engine, setTick } = harness(date, { noWingStrike: true });
    await engine.updateSettings({ enabled: true, underlyings: [u], wingSteps: 8 }, at(date, '09:00'));
    const t = at(date, '09:21');
    setTick(u, 2_500_000, t - 500); setTick(CE, 10_000, t - 500); setTick(PE, 9_000, t - 500);
    await engine.tick(t);
    expect(engine.positions().filter(p => p.tradeDate === date)).toHaveLength(0);
    await engine.tick(at(date, '09:31'));
    expect(engine.events(date).find(e => e.type === 'SKIPPED')?.message).toMatch(/wing/);
  });
});
