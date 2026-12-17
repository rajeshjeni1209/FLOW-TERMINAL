import { describe, expect, it } from 'vitest';
import type { LevelBar, LiveTick, SrBand } from '@flow/shared';
import { AutoPaperEngine, lossStreak, type AutoPaperDeps } from '../src/autopaper/engine.js';
import { bandsFor, exitFor, findSetups, nextTarget } from '../src/autopaper/setup.js';

// Synthetic candles test the pure rules and the engine's paper bookkeeping only (CLAUDE.md); they never feed the running app.
const IST = 19_800_000;
const at = (date: string, hhmm: string) => Date.parse(`${date}T${hhmm}:00Z`) - IST;
const bar = (t: number, open: number, high: number, low: number, close: number): LevelBar => ({ timestamp: t, open, high, low, close });
const FIVE = 300_000;

/** 6 candles above a support band at 1000, a pin into it, then a green confirmation. */
function supportDay(date: string, confirmGreen = true): LevelBar[] {
  const t0 = at(date, '09:15'); const out: LevelBar[] = [];
  for (let i = 0; i < 6; i++) out.push(bar(t0 + i * FIVE, 1010, 1012, 1008, 1010));
  out.push(bar(t0 + 6 * FIVE, 1008, 1009.5, 999, 1009));                          // pin 09:45: lower wick 9 of 10.5
  out.push(confirmGreen ? bar(t0 + 7 * FIVE, 1009, 1013, 1008.5, 1012) : bar(t0 + 7 * FIVE, 1009, 1010, 1005, 1006));
  return out;
}
const bands: SrBand[] = [{ name: 'PDL', lo: 997.5, hi: 1002.5 }, { name: 'PDH', lo: 1047.5, hi: 1052.5 }];

describe('auto paper setup rules', () => {
  it('detects pin + confirmation at support with stop beyond the wick and the next band as target', () => {
    const [s] = findSetups(supportDay('2026-01-12'), bands, { start: '09:30', end: '11:00' });
    expect(s).toMatchObject({ side: 'CE', stop: 999, target: 1047.5, ref: 1012, band: { name: 'PDL' } });
    expect(s.decisionAt).toBe(at('2026-01-12', '09:55'));
  });

  it('needs the confirmation candle and the entry window', () => {
    expect(findSetups(supportDay('2026-01-12', false), bands, { start: '09:30', end: '11:00' })).toEqual([]);
    expect(findSetups(supportDay('2026-01-12'), bands, { start: '10:00', end: '11:00' })).toEqual([]);
  });

  it('detects the mirror setup at resistance', () => {
    const t0 = at('2026-01-12', '09:15');
    const bars = [...Array.from({ length: 6 }, (_, i) => bar(t0 + i * FIVE, 1040, 1042, 1038, 1040)),
      bar(t0 + 6 * FIVE, 1042, 1051, 1041, 1041.5), bar(t0 + 7 * FIVE, 1041.5, 1042, 1037, 1038)];
    const [s] = findSetups(bars, bands, { start: '09:30', end: '11:00' });
    expect(s).toMatchObject({ side: 'PE', stop: 1051, target: 1002.5, band: { name: 'PDH' } });
  });

  it('target needs a band beyond 1R; exits check the stop first', () => {
    expect(nextTarget(bands, 'CE', 1040, 10)).toBeNull();
    expect(exitFor('CE', 999, 1047.5, 999)).toBe('STOP');
    expect(exitFor('CE', 999, 1047.5, 1047.5)).toBe('TARGET');
    expect(exitFor('PE', 1051, 1002.5, 1020)).toBeNull();
  });

  it('builds PDH / PDL bands of ± half the tolerance next to swing zones', () => {
    const b = bandsFor([{ kind: 'ZONE', label: '', price: 1020, zone: { low: 1018, high: 1022, touches: 3, swingHighs: 2, swingLows: 1, daily: true, lastTouch: 0, strength: 6 } }], { high: 1050, low: 1000 }, 6);
    expect(b).toEqual([{ name: 'PDL', lo: 997, hi: 1003 }, { name: 'S/R ×3 D', lo: 1018, hi: 1022 }, { name: 'PDH', lo: 1047, hi: 1053 }]);
  });
});

describe('auto paper engine (paper fills only)', () => {
  const date = '2026-01-12';
  const daily = Array.from({ length: 20 }, (_, i) => bar(at('2025-12-10', '09:15') + i * 86_400_000, 1020, 1050, 1000, 1020));
  function harness() {
    const ticks = new Map<number, LiveTick>();
    const setTick = (id: number, price: number, time: number) => ticks.set(id, { instrumentId: id, exchangeSegment: 0, instrumentType: 0, lastTradePricePaise: price, lastTradeTime: time, receivedAt: time, stale: false });
    const events: string[] = [];
    const deps: AutoPaperDeps = {
      candles: async (_id, size, from, to) => size === '1d' ? daily : size === '5m' ? supportDay(date).filter(b => b.timestamp >= from && b.timestamp <= to) : [],
      quote: async () => null,
      tick: id => ticks.get(id),
      pin: async () => undefined,
      contract: async (_u, _at, _spot, type) => ({ id: 99, symbol: `TEST 1010 ${type}`, optionType: type, expiry: '2026-01-15', strike: 1010, lotSize: 20 }),
      name: () => 'TEST',
      isDerivative: id => id === 777,
      log: msg => { events.push(msg); }
    };
    return { engine: new AutoPaperEngine(deps), setTick };
  }

  it('enters on the confirmation close, exits at the stop, and books charges — all on paper', async () => {
    const { engine, setTick } = harness();
    await engine.updateSettings({ enabled: true, underlyings: [1], lots: 1, maxTradesPerDay: 2 }, at(date, '09:00'));
    const decision = at(date, '09:55') + 5_000;
    setTick(1, 1012, decision - 1_000); setTick(99, 150, decision - 1_000);
    await engine.tick(decision);
    let st = engine.status(decision);
    expect(st.realOrders).toBe(false);
    expect(st.open).toHaveLength(1);
    expect(st.open[0]).toMatchObject({ side: 'CE', optionId: 99, qty: 20, entryPrice: Math.round(150 * 1.005), stop: 999, target: 1047 });   // PDH 1050 − round(tolerance 5 / 2)

    const later = at(date, '10:02');
    setTick(1, 998, later - 500); setTick(99, 120, later - 500);
    await engine.tick(later);
    st = engine.status(later);
    expect(st.open).toHaveLength(0);
    const [t] = engine.trades();
    expect(t).toMatchObject({ status: 'CLOSED', exitReason: 'STOP', exitPrice: Math.round(120 * 0.995) });
    expect(t.net!).toBeLessThan(t.gross!);
    expect(st.today).toMatchObject({ trades: 1, lossStreak: 1 });
    expect(st.gates.open).toBe(false);
    expect(engine.events(date).map(e => e.type)).toEqual(expect.arrayContaining(['RUNNING', 'LEVELS', 'ENTRY', 'EXIT']));
  });

  it('counts losing streaks from the end', () => {
    const t = (net: number) => ({ net }) as never;
    expect(lossStreak([t(5), t(-1), t(0)])).toBe(2);
    expect(lossStreak([t(-1), t(5)])).toBe(0);
  });

  it('rejects invalid settings', async () => {
    const { engine } = harness();
    await expect(engine.updateSettings({ windowStart: '11:00', windowEnd: '10:00' })).rejects.toThrow(/windowStart/);
    await expect(engine.updateSettings({ lots: 0 })).rejects.toThrow(/lots/);
    await expect(engine.updateSettings({ underlyings: [1, 777] })).rejects.toThrow(/cannot be an underlying/);
    await expect(engine.updateSettings({ dayOverride: { date: '2026-01-12', windowEnd: '15:30', maxTradesPerDay: 5 } })).rejects.toThrow(/dayOverride/);
    await expect(engine.updateSettings({ dayOverride: { date: '2026-01-12', windowEnd: '15:00', maxTradesPerDay: 5 } })).resolves.toMatchObject({ dayOverride: { windowEnd: '15:00' } });
  });
});

describe('one-day override', () => {
  it('changes the entry window and trade limit on its date only', async () => {
    const { effective } = await import('../src/autopaper/engine.js');
    const base = { enabled: true, underlyings: [1], lots: 1, maxTradesPerDay: 2, maxDailyLoss: 3000, stopAfterLosses: 2, slippagePct: 0.5,
      windowStart: '09:30', windowEnd: '11:00', exitTime: '15:15', dayOverride: { date: '2026-01-12', windowEnd: '15:00', maxTradesPerDay: 5 } };
    expect(effective(base, at('2026-01-12', '12:00'))).toMatchObject({ windowEnd: '15:00', maxTradesPerDay: 5 });
    expect(effective(base, at('2026-01-13', '10:00'))).toMatchObject({ windowEnd: '11:00', maxTradesPerDay: 2 });
  });
});

describe('live setup view', () => {
  it('reports a pin waiting for its confirmation candle', async () => {
    const { pendingPin } = await import('../src/autopaper/setup.js');
    const bars = supportDay('2026-01-12').slice(0, 7);          // up to the pin, confirmation not closed yet
    expect(pendingPin(bars, bands)).toMatchObject({ side: 'CE', stop: 999, band: { name: 'PDL' } });
    expect(pendingPin(supportDay('2026-01-12'), bands)).toBeNull();   // last candle is the confirmation, not a pin
  });

  it('lists today\'s setups, nearest zones and flags the entry window', async () => {
    const date = '2026-01-12';
    const daily = Array.from({ length: 20 }, (_, i) => bar(at('2025-12-10', '09:15') + i * 86_400_000, 1020, 1050, 1000, 1020));
    const tick: LiveTick = { instrumentId: 1, exchangeSegment: 0, instrumentType: 0, lastTradePricePaise: 1012, lastTradeTime: at(date, '10:00') - 500, receivedAt: at(date, '10:00') - 500, stale: false };
    const engine = new AutoPaperEngine({
      candles: async (_id, size, from, to) => size === '1d' ? daily : size === '5m' ? supportDay(date).filter(b => b.timestamp >= from && b.timestamp <= to) : [],
      quote: async () => null, tick: () => tick, pin: async () => undefined, contract: async () => null, name: () => 'TEST', isDerivative: () => false, log: () => undefined
    });
    const live = await engine.live(1, at(date, '10:00'));
    expect(live.setups).toHaveLength(1);
    expect(live.setups[0]).toMatchObject({ side: 'CE', inWindow: true });
    expect(live.nearestSupport?.name).toBe('PDL');
    expect(live.nearestResistance?.name).toBe('PDH');
    expect(live.fresh).toBe(true);
  });
});
