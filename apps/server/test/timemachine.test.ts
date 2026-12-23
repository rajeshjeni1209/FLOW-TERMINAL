import { describe, expect, it } from 'vitest';
import { history, percentiles, ratioPools, replay, rng, verdict, type Session, type SessionBar } from '../src/timemachine/simulate.js';
import { toSessions, tradeTerms } from '../src/timemachine/service.js';

// Synthetic sessions (pure logic only; nothing reaches the running app).
const IST = 5.5 * 3600_000;
const open0915 = (day: string) => Date.parse(`${day}T09:15:00Z`) - IST;
/** A session whose every bar moves by `step` (ratio) with a fixed high/low band. */
function session(day: string, step: number, band = 0.001, slots = 75): Session {
  const bars: SessionBar[] = [];
  let price = 10_000;
  for (let slot = 0; slot < slots; slot++) {
    const open = price, close = price * step;
    bars.push({ slot, time: open0915(day) + slot * 300_000, open, high: Math.max(open, close) * (1 + band), low: Math.min(open, close) * (1 - band), close });
    price = close;
  }
  return { date: day, bars };
}

describe('time machine', () => {
  it('is repeatable with the same seed', () => {
    const a = rng(19), b = rng(19), c = rng(20);
    const xs = [a(), a(), a()], ys = [b(), b(), b()];
    expect(xs).toEqual(ys);
    expect(c()).not.toBe(xs[0]);
    expect(xs.every(x => x >= 0 && x < 1)).toBe(true);
  });

  it('rising history hits a long target first; falling history hits the stop', () => {
    const up = ratioPools([session('2026-12-01', 1.002), session('2026-12-02', 1.002)]);
    const plan = { entry: 10_000, stop: 9_900, target: 10_100, startSlot: 10, lastSlot: 71 };
    expect(replay(up, plan, 1000, 19).outcomes).toEqual({ TARGET: 1000, STOP: 0, OPEN: 0 });
    const down = ratioPools([session('2026-12-01', 0.998)]);
    expect(replay(down, plan, 1000, 19).outcomes).toEqual({ TARGET: 0, STOP: 1000, OPEN: 0 });
    // Short plan on falling history: target (below) first.
    expect(replay(down, { ...plan, stop: 10_100, target: 9_900 }, 1000, 19).outcomes.TARGET).toBe(1000);
  });

  it('counts a bar touching both levels as the stop, and fills a gap at the bar open', () => {
    // One slot whose bar spans ±5 %: touches both a 1 % stop and a 1 % target.
    const wide: Session = { date: '2026-12-01', bars: [
      { slot: 9, time: 0, open: 100, high: 100, low: 100, close: 100 },
      { slot: 10, time: 0, open: 100, high: 105, low: 95, close: 100 }
    ] };
    const plan = { entry: 10_000, stop: 9_900, target: 10_100, startSlot: 10, lastSlot: 10 };
    const r = replay(ratioPools([wide]), plan, 100, 1, 0);
    expect(r.outcomes.STOP).toBe(100);
    // Gap down through the stop: opens 3 % lower, fill at the open (worse than the stop).
    const gap: Session = { date: '2026-12-01', bars: [
      { slot: 9, time: 0, open: 100, high: 100, low: 100, close: 100 },
      { slot: 10, time: 0, open: 97, high: 97.5, low: 96, close: 97 }
    ] };
    const g = replay(ratioPools([gap]), plan, 10, 1, 0);
    expect(g.outcomes.STOP).toBe(10);
    expect(g.exits[0]).toBe(9_700);
  });

  it('leaves trades open at the exit time when no level is reached', () => {
    const flat = ratioPools([session('2026-12-01', 1, 0)]);
    const r = replay(flat, { entry: 10_000, stop: 9_000, target: 11_000, startSlot: 10, lastSlot: 71 }, 500, 3);
    expect(r.outcomes.OPEN).toBe(500);
    expect(new Set(r.exits)).toEqual(new Set([10_000]));
  });

  it('history re-runs the same time and % distances on each past day', () => {
    const days = history([session('2026-12-01', 1.002), session('2026-12-02', 0.998)],
      { entry: 10_000, stop: 9_900, target: 10_100, startSlot: 10, lastSlot: 71 });
    expect(days.map(d => d.outcome)).toEqual(['TARGET', 'STOP']);
    // Entry is the close of the bar that ends at the entry time (slot 9), not a later bar.
    expect(days[0]!.entry).toBeCloseTo(10_000 * 1.002 ** 10, 6);
    expect(days[0]!.r).toBeCloseTo(1, 1);
    expect(days[1]!.r).toBeCloseTo(-1, 1);
  });

  it('builds IST sessions before the run day only', () => {
    const rows = [
      [open0915('2026-12-18'), 1, 2, 1, 2, 0], [open0915('2026-12-18') + 300_000, 2, 3, 2, 3, 0],
      [open0915('2026-12-21'), 9, 9, 9, 9, 0],                 // the run day: excluded (no look-ahead)
      [open0915('2026-12-18') - 300_000, 5, 5, 5, 5, 0],        // 09:10 pre-open: not a session slot
      [open0915('2026-12-18') + 76 * 300_000, 5, 5, 5, 5, 0]    // 15:35: after the session
    ];
    const s = toSessions(rows, '2026-12-21', 60);
    expect(s).toHaveLength(1);
    expect(s[0]!.date).toBe('2026-12-18');
    expect(s[0]!.bars.map(b => b.slot)).toEqual([0, 1]);
  });

  it('gives a plain verdict against the break-even share for the plan R', () => {
    expect(verdict(500, 500, 1)).toMatch(/^Close to a coin flip/);
    expect(verdict(500, 500, 2)).toMatch(/^Strongly toward the target/); // 50 % vs 33.3 % break-even
    expect(verdict(450, 550, 2)).toMatch(/^Leans toward the target/);  // 45 % vs 33.3 %
    expect(verdict(200, 800, 1)).toMatch(/^Strongly toward the stop/);
    expect(verdict(560, 440, 1)).toMatch(/^Leans toward the target/);
    expect(verdict(0, 0, 1)).toMatch(/rarely resolves/);
    expect(percentiles([5, 1, 3, 2, 4], [0, 50, 100])).toEqual([1, 3, 5]);
  });

  it('takes the charges preset and lot from the scrip master type', () => {
    expect(tradeTerms('OPTIDX', 20)).toMatchObject({ preset: 'OPTIONS', lotSize: 20 });
    expect(tradeTerms('FUTSTK', 500)).toMatchObject({ preset: 'FUTURES', lotSize: 500 });
    expect(tradeTerms('STK', 0)).toMatchObject({ preset: 'EQUITY_INTRADAY', lotSize: 1 });
    expect(tradeTerms('IDX', 0)).toMatchObject({ preset: 'NONE', lotSize: null });
    expect(tradeTerms('OPTFUT', 10).note).toMatch(/Commodity/);
  });
});
