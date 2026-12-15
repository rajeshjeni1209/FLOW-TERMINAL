import { describe, expect, it } from 'vitest';
import type { Candle, StrategyConfig } from '@flow/shared';
import { computeOutcome, toTimeframe, type OutcomeInput } from '../src/forward/outcome.js';

const T0 = Date.UTC(2026, 0, 12, 3, 45); // Mon 09:15 IST
const MIN = 60_000;
/** 1m candle i minutes after 09:15. */
const m = (i: number, o: number, h: number, l: number, c: number): Candle => ({ timestamp: T0 + i * MIN, open: o, high: h, low: l, close: c, volume: 10 });
const flat = (i: number, p: number) => m(i, p, p + 5, p - 5, p);

const config: OutcomeInput['config'] = {
  direction: 'BEARISH', timeframe: '2m', stopLoss: { type: 'PERCENT', value: 0.2 }, target: { type: 'R_MULTIPLE', value: 3 },
  timeWindow: { start: '09:30', end: '14:45', squareOff: '15:15' }
};
// Signal candle closes at 10:15 (minute 60). Reference 100_000, stop 100_200 (0.2%), target 99_400 (3R).
const signalTime = T0 + 60 * MIN;
const base = (minutes: Candle[], over: Partial<OutcomeInput> = {}): OutcomeInput =>
  ({ config, signalTime, reference: 100_000, levelsOn: 'SIGNAL', stopLoss: 100_200, target: 99_400, minutes, now: T0 + 400 * MIN, ...over });

describe('forward outcome', () => {
  it('enters at the next candle open and reports target hits with R and excursions (short)', () => {
    const path = [m(60, 100_000, 100_050, 99_950, 99_980), m(61, 99_980, 100_000, 99_900, 99_920),
      m(62, 99_920, 99_930, 99_700, 99_710), m(63, 99_710, 99_720, 99_380, 99_400)];
    const o = computeOutcome(base(path));
    expect(o.entryPrice).toBe(100_000);
    expect(o.exit).toBe('TARGET');
    expect(o.exitPrice).toBe(99_400);
    expect(o.resultR).toBeCloseTo(3, 9);
    expect(o.final).toBe(true);
    expect(o.maeR).toBeCloseTo(-0.25, 9);       // worst high 100_050 before exit
  });

  it('assumes the stop first when a strategy-timeframe candle touches both', () => {
    const path = [m(60, 100_000, 100_250, 99_350, 99_500), m(61, 99_500, 99_600, 99_300, 99_400)];
    expect(computeOutcome(base(path)).exit).toBe('STOP');
  });

  it('squares off at the configured time', () => {
    const path = Array.from({ length: 330 }, (_, k) => flat(60 + k, 99_990));
    const o = computeOutcome(base(path));
    expect(o.exit).toBe('SQUARE_OFF');
    expect(o.exitTime).toBe(T0 + 360 * MIN);    // 15:15
    expect(o.entryPrice).toBe(99_990);          // next candle open, not the reference
    expect(o.points).toBeCloseTo(0, 9);
  });

  it('is OPEN (not final) while the session is running and only uses closed candles', () => {
    const path = Array.from({ length: 10 }, (_, k) => flat(60 + k, 99_990));
    const o = computeOutcome(base(path, { now: T0 + 66 * MIN + 30_000 }));
    expect(o.exit).toBe('OPEN');
    expect(o.final).toBe(false);
    expect(o.after[0]).toMatchObject({ minutes: 5, price: 99_990, move: 10, moveR: 0.05 });
    expect(o.after[1].price).toBeNull();        // 15 minutes later has not happened yet
  });

  it('reports premium changes for the option at 5/15/30 minutes', () => {
    const path = Array.from({ length: 40 }, (_, k) => flat(60 + k, 99_900));
    const option = Array.from({ length: 40 }, (_, k) => flat(60 + k, 20_000 + k * 100));
    const o = computeOutcome(base(path, { optionMinutes: option, optionAtSignal: 20_000 }));
    expect(o.after.map(a => a.premiumChange)).toEqual([400, 1_400, 2_900]);
  });

  it('simulates on the premium when levels are on the option (always long premium)', () => {
    const option = [m(60, 20_000, 20_100, 19_900, 20_050), m(61, 20_050, 20_100, 20_000, 20_080), m(62, 20_080, 24_500, 20_000, 24_000), m(63, 24_000, 24_100, 23_900, 24_000)];
    const o = computeOutcome(base([], { levelsOn: 'OPTION', reference: 20_000, stopLoss: 18_000, target: 26_000, optionMinutes: option, optionAtSignal: 20_000, now: T0 + 65 * MIN }));
    expect(o.entryPrice).toBe(20_000);
    expect(o.exit).toBe('OPEN');             // target 20_000 + 3 × 2_000 = 26_000 not reached
    expect(o.mfeR).toBeCloseTo(2.25, 9);
  });

  it('builds strategy-timeframe candles from 1m', () => {
    expect(toTimeframe([m(0, 1, 3, 0, 2), m(1, 2, 4, 1, 3)], '2m')).toEqual([{ timestamp: T0, open: 1, high: 4, low: 0, close: 3, volume: 20 }]);
  });
});

void ({} as StrategyConfig);
