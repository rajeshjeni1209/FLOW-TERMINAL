import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { istTimeOnDay, type LiveTick, type StreamMode } from '@flow/shared';
import { SahiMarketDataProvider } from '../src/infrastructure/SahiMarketDataProvider.js';
import type { SahiAuthService } from '../src/infrastructure/SahiAuthService.js';
import { RollingGzipWriter, dayFiles, readNdjsonGz, slotLabel } from '../src/capture/writer.js';
import { OrderflowCapture, type CaptureDeps } from '../src/capture/service.js';
import { ContractAnalyzer, analyzeDay, compareMinutes, pearson, readDhanCsv, renderDayReport, summarizeDays, FEED_CRITERIA, type DayAnalysis } from '../src/capture/analysis.js';
import { backupDay } from '../src/capture/backup.js';
import type { OptionContract } from '../src/strategy/options.js';

// Synthetic ticks below only exercise pure logic; they never reach the running app (hard rule 1).
const DAY = '2027-01-05'; // a Tuesday
const T = (hhmm: string, sec = 0, ms = 0) => istTimeOnDay(Date.parse(`${DAY}T06:00:00Z`), hhmm) + sec * 1000 + ms;

let tmp: string;
beforeEach(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-capture-')); });
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

describe('stream pins by owner', () => {
  it('unpinning one owner keeps instruments another owner still pins, in the richest mode', async () => {
    const auth = { getToken: () => Promise.reject(new Error('no credentials in tests')), invalidate() {} } as unknown as SahiAuthService;
    const stream = new SahiMarketDataProvider(auth, () => undefined);
    await stream.pin([1, 2], 'QUOTE');
    await stream.pin([2, 3], 'DEPTH', 'orderflow-capture');
    expect(stream.status().subscribedInstrumentIds.sort()).toEqual([1, 2, 3]);
    expect(stream.pinnedByOther(2, 'orderflow-capture')).toBe(true);
    expect(stream.pinnedByOther(3, 'orderflow-capture')).toBe(false);
    await stream.unpin([2, 3], 'orderflow-capture');
    expect(stream.status().subscribedInstrumentIds.sort()).toEqual([1, 2]);
    await stream.unpin([1]);
    expect(stream.status().subscribedInstrumentIds).toEqual([2]);
    stream.stop();
  });
});

describe('rolling gzip writer', () => {
  it('starts a new complete file each 15-minute slot and never reuses a name', async () => {
    let now = T('09:14', 59);
    const w = new RollingGzipWriter(tmp, 'fut', () => now);
    w.write({ a: 1 });
    now = T('09:15', 0); w.write({ a: 2 });
    now = T('09:29', 59); w.write({ a: 3 });
    now = T('09:30', 0); w.write({ a: 4 });
    await w.close();
    expect(slotLabel(T('09:29', 59))).toBe('0915');
    const files = dayFiles(path.join(tmp, DAY), 'fut');
    expect(files.map(f => path.basename(f).split('_')[1])).toEqual(['0900', '0915', '0930']);
    const got: number[] = [];
    for (const f of files) await readNdjsonGz(f, r => got.push(r.a));
    expect(got).toEqual([1, 2, 3, 4]);
  });

  it('close waits for every earlier slot: nothing is lost under a burst across many files', async () => {
    let now = T('09:15');
    const w = new RollingGzipWriter(tmp, 'fut', () => now);
    for (let i = 0; i < 8_000; i++) { now = T('09:15') + i * 1000; w.write({ i, pad: 'x'.repeat(200) }); if (i % 25 === 0) w.flush(); }
    await w.close();
    const seen: number[] = [];
    const files = dayFiles(path.join(tmp, DAY), 'fut');
    for (const f of files) { const r = await readNdjsonGz(f, x => { seen.push(x.i); }); expect(r.truncated).toBe(false); }
    expect(files.length).toBeGreaterThan(5);
    expect(seen).toEqual(Array.from({ length: 8_000 }, (_, i) => i));
    expect(w.stats.dropped).toBe(0);
  });

  it('reads a file whose gzip tail is cut off (crash) up to the last flushed record', async () => {
    const file = path.join(tmp, 'x.ndjson.gz');
    const gz = zlib.createGzip();
    const chunks: Buffer[] = [];
    gz.on('data', c => chunks.push(c));
    gz.write('{"a":1}\n{"a":2}\n');
    await new Promise<void>(r => gz.flush(zlib.constants.Z_SYNC_FLUSH, () => r()));
    fs.writeFileSync(file, Buffer.concat(chunks)); // no gzip trailer: like a process killed mid-file
    const got: number[] = [];
    const res = await readNdjsonGz(file, r => got.push(r.a));
    expect(got).toEqual([1, 2]);
    expect(res.records).toBe(2);
    expect(res.truncated).toBe(true);
  });
});

const opt = (id: number, strike: number, type: 'CE' | 'PE'): OptionContract => ({ id, symbol: `OPT${strike}${type}`, optionType: type, expiry: '2027-01-12', strike: strike * 100, lotSize: 65 });
const strikesAround = (spotPaise: number, n: number) => {
  const atm = Math.round(spotPaise / 100 / 50) * 50;
  const out: OptionContract[] = [];
  for (let k = -n; k <= n; k++) { const s = atm + k * 50; out.push(opt(s * 10 + 1, s, 'CE'), opt(s * 10 + 2, s, 'PE')); }
  return out;
};

function harness(overrides: Partial<CaptureDeps> = {}) {
  let now = T('08:59');
  const pins = new Map<number, StreamMode>();
  const alerts: string[] = [];
  const closed: string[] = [];
  const deps: CaptureDeps = {
    now: () => now,
    pin: async (ids, mode) => { for (const id of ids) pins.set(id, mode); },
    unpin: async ids => { for (const id of ids) pins.delete(id); },
    futures: async () => [{ id: 901, symbol: 'NIFTY27JANF', expiry: '2027-01-27', lotSize: 65 }, { id: 902, symbol: 'NIFTY24FEBF', expiry: '2027-02-24', lotSize: 65 }],
    prevDayVolume: async id => ({ day: '2027-01-04', volume: id === 901 ? 5_000_000 : 900_000 }),
    optionBand: async (_u, _at, spot, n) => strikesAround(spot, n),
    spotQuote: async () => 2_500_000,
    tokenExpiresAt: () => now + 3_600_000,
    streamStatus: () => ({ connected: true, lastError: null }),
    diskFreePct: () => 55,
    refreshMaster: async () => undefined,
    clockCheck: async () => ({ ntpSynchronized: 'yes' }),
    alert: key => { alerts.push(key); },
    afterClose: async (_dir, day) => { closed.push(day); },
    log: () => undefined,
    ...overrides
  };
  const cap = new OrderflowCapture(deps, { rootDir: tmp, underlyingId: 100, vixId: 200 });
  return { cap, pins, alerts, closed, setNow: (v: number) => { now = v; }, get now() { return now; } };
}

const tick = (id: number, at: number, price: number, extra: Partial<NonNullable<LiveTick['quote']>> = {}): LiveTick => ({
  instrumentId: id, exchangeSegment: 3, instrumentType: 4, lastTradePricePaise: price, lastTradeTime: at - 5, receivedAt: at, stale: false,
  quote: { lastTradePrice: price, lastTradeTime: at - 5, lastTradeQty: 65, volumeToday: 1000, averagePrice: price, openPrice: price, highPrice: price, lowPrice: price,
    prevClosePrice: price, dprUpper: 0, dprLower: 0, yearlyHigh: 0, yearlyLow: 0, prevOpenInterest: null, openInterest: 10, totalBuyQty: 0, totalSellQty: 0,
    bestBuys: [{ price: price - 5, qty: 130, numOrders: 2 }], bestSells: [{ price: price + 5, qty: 195, numOrders: 3 }], ...extra }
});

describe('order-flow capture service', () => {
  it('captures futures (DEPTH, raw), spot/VIX ticks, minute option snapshots, follows the 10:15 ATM strike, and closes the day', async () => {
    const h = harness();
    await h.cap.step(T('08:59')); // before 09:00: nothing
    expect(h.cap.status().phase).toBe('IDLE');
    h.setNow(T('09:05')); await h.cap.step(h.now);
    const st = h.cap.status();
    expect(st.phase).toBe('RUNNING');
    expect(st.futures.map(f => [f.id, f.primary])).toEqual([[901, true], [902, false]]);
    expect(h.pins.get(901)).toBe('DEPTH');
    expect(h.pins.get(902)).toBe('DEPTH');
    expect(h.pins.get(100)).toBe('QUOTE');
    expect(h.pins.get(200)).toBe('QUOTE');
    expect(st.options).toBe(42); // ATM ± 10, CE + PE
    expect(h.pins.get(250001)).toBe('DEPTH');

    // Every futures tick is stored, including an identical repeat (no de-duplication).
    for (let s = 0; s < 3; s++) { h.setNow(T('09:15', s)); h.cap.onTick(tick(901, h.now, 2_510_000)); h.cap.onTick(tick(901, h.now, 2_510_000)); }
    h.cap.onTick(tick(100, T('09:15', 1), 2_500_000));
    h.cap.onTick(tick(200, T('09:15', 1), 1_300));
    h.cap.onTick(tick(250001, T('09:15', 1), 12_000));
    h.cap.onTick(tick(999, T('09:15', 1), 1)); // not captured
    expect(h.cap.status().futures[0].ticks).toBe(6);

    // 10:15:00 snapshot labels the slot and follows the ATM strike (25000).
    h.cap.onTick(tick(100, T('10:14', 59), 2_501_000));
    h.cap.onTick(tick(901, T('10:14', 59), 2_510_000));
    h.setNow(T('10:15', 0, 3)); await h.cap.step(h.now);
    expect(h.cap.status().followedStrike).toBe(2_500_000);

    // Spot runs 1000 points away: the window moves, the followed strike stays subscribed.
    h.cap.onTick(tick(100, T('10:15', 30), 2_600_000));
    h.cap.onTick(tick(901, T('10:15', 59), 2_610_000));
    h.setNow(T('10:16', 0, 2)); await h.cap.step(h.now);
    await new Promise(r => setTimeout(r, 10));
    expect(h.pins.has(250001)).toBe(true);
    expect(h.pins.has(250002)).toBe(true);
    expect(h.pins.has(248001)).toBe(false); // 24800 CE dropped (beyond ±12, not followed)
    expect(h.pins.get(260001)).toBe('DEPTH');

    h.setNow(T('15:31')); await h.cap.step(h.now);
    expect(h.cap.status().phase).toBe('DONE');
    expect(h.pins.size).toBe(0);
    expect(h.closed).toEqual([DAY]);

    const dir = path.join(tmp, DAY);
    const futs: any[] = [], snaps: any[] = [], events: any[] = [], idx: any[] = [];
    for (const f of dayFiles(dir, 'fut')) await readNdjsonGz(f, r => futs.push(r));
    for (const f of dayFiles(dir, 'opt')) await readNdjsonGz(f, r => snaps.push(r));
    for (const f of dayFiles(dir, 'events')) await readNdjsonGz(f, r => events.push(r));
    for (const f of dayFiles(dir, 'idx')) await readNdjsonGz(f, r => idx.push(r));
    expect(futs).toHaveLength(8);
    expect(futs[0]).toMatchObject({ id: 901, p: 2_510_000, q: 65, v: 1000, b: [[2_509_995, 130, 2]], a: [[2_510_005, 195, 3]] });
    expect(futs[0].r).toBeTypeOf('number');
    expect(futs[0].t).toBeTypeOf('number');
    expect(idx.map(r => r.id)).toEqual([100, 200, 100, 100]);
    const s1015 = snaps.filter(s => s.label === '10:15:00' && s.k === 'snap');
    expect(s1015.length).toBe(42);
    expect(s1015.find(s => s.id === 250001)).toMatchObject({ p: 12_000, bp: 11_995, ap: 12_005, ageMs: expect.any(Number) });
    const roll = events.find(e => e.type === 'ROLLOVER_CHOICE');
    expect(roll.primaryId).toBe(901);
    expect(roll.contracts[1].prevDayVolume).toBe(900_000);
    expect(events.some(e => e.type === 'CLOCK')).toBe(true);
    expect(events.some(e => e.type === 'FOLLOW_STRIKE' && e.strike === 2_500_000)).toBe(true);
  });

  it('picks the next month when it had more volume on the previous trading day', async () => {
    const h = harness({ prevDayVolume: async id => ({ day: '2027-01-04', volume: id === 902 ? 7 : 3 }) });
    h.setNow(T('09:05')); await h.cap.step(h.now);
    expect(h.cap.status().futures.find(f => f.primary)?.id).toBe(902);
    await h.cap.stop();
  });

  it('alerts: no futures ticks by 09:16, 60 s without ticks, expired token, low disk', async () => {
    let tokenExp: number | null = T('12:00');
    const h = harness({ tokenExpiresAt: () => tokenExp, diskFreePct: () => 12 });
    h.setNow(T('09:05')); await h.cap.step(h.now);
    expect(h.alerts).toContain('DISK_LOW');
    h.setNow(T('09:16')); await h.cap.step(h.now);
    expect(h.alerts).toContain('NO_FUT_TICKS_0916');
    h.cap.onTick(tick(901, T('09:20'), 2_500_000));
    h.setNow(T('09:21', 0)); await h.cap.step(h.now);
    expect(h.alerts.filter(a => a.startsWith('FUT_GAP_'))).toHaveLength(0);
    h.setNow(T('09:21', 1)); await h.cap.step(h.now);
    expect(h.alerts.filter(a => a.startsWith('FUT_GAP_'))).toHaveLength(1);
    tokenExp = null;
    h.setNow(T('09:23')); await h.cap.step(h.now);
    expect(h.alerts).toContain('TOKEN_EXPIRED');
    await h.cap.stop();
  });

  it('does not count the quiet time before 09:15 as a gap', async () => {
    const h = harness();
    h.setNow(T('09:00')); await h.cap.step(h.now);
    h.cap.onTick(tick(901, T('09:08'), 2_500_000)); // last pre-open tick
    h.setNow(T('09:15')); await h.cap.step(h.now);
    expect(h.alerts).toEqual([]);
    h.setNow(T('09:16', 1)); await h.cap.step(h.now); // still silent 61 s after the open
    expect(h.alerts.filter(a => a.startsWith('FUT_GAP_'))).toHaveLength(1);
    await h.cap.stop();
  });

  it('retries setup until the token/REST works, then becomes ready', async () => {
    let up = false;
    const h = harness({ futures: async () => { if (!up) throw new Error('401'); return [{ id: 901, symbol: 'F1', expiry: '2027-01-27', lotSize: 65 }]; } });
    h.setNow(T('09:00')); await h.cap.step(h.now);
    expect(h.cap.status().ready).toBe(false);
    up = true;
    h.setNow(T('09:00', 10)); await h.cap.step(h.now);
    expect(h.cap.status().ready).toBe(false); // waits 20 s between tries
    h.setNow(T('09:00', 21)); await h.cap.step(h.now);
    expect(h.cap.status()).toMatchObject({ ready: true, futures: [{ id: 901, primary: true }] });
    await h.cap.stop();
  });

  it('waits for previous-day volume until 09:14, then uses the front month and says so', async () => {
    const h = harness({ prevDayVolume: async () => null });
    h.setNow(T('09:05')); await h.cap.step(h.now);
    expect(h.cap.status().ready).toBe(false);
    expect(h.pins.get(902)).toBe('DEPTH'); // both contracts are already being captured
    h.setNow(T('09:14')); await h.cap.step(h.now);
    expect(h.cap.status().futures.find(f => f.primary)?.id).toBe(901);
    expect(h.alerts).toContain('ROLLOVER_VOLUME_UNKNOWN');
    await h.cap.stop();
  });

  it('after a mid-day restart keeps following the 10:15 ATM strike', async () => {
    const h1 = harness();
    h1.setNow(T('09:05')); await h1.cap.step(h1.now);
    h1.cap.onTick(tick(100, T('10:14', 59), 2_500_000));
    h1.setNow(T('10:15')); await h1.cap.step(h1.now);
    await h1.cap.stop();
    const h2 = harness({ spotQuote: async () => 2_600_000 });
    h2.setNow(T('12:00')); await h2.cap.step(h2.now);
    expect(h2.cap.status()).toMatchObject({ followedStrike: 2_500_000, options: 44, ready: true });
    expect(h2.pins.get(250001)).toBe('DEPTH');
    await h2.cap.stop();
  });

  it('refreshes the scrip master once before the open, and shows a live estimated CVD', async () => {
    let refreshed = 0;
    const h = harness({ refreshMaster: async () => { refreshed++; } });
    h.setNow(T('08:46')); await h.cap.step(h.now); await h.cap.step(h.now);
    expect(refreshed).toBe(1);
    h.setNow(T('09:05')); await h.cap.step(h.now);
    h.cap.onTick(tick(901, T('09:15', 1), 1000, { volumeToday: 100 }));
    h.cap.onTick(tick(901, T('09:15', 2), 1005, { volumeToday: 165 })); // at the previous ask → buy 65
    h.setNow(T('09:15', 10));
    expect(h.cap.status().futures[0]).toMatchObject({ cvdFirstHourPrevQuote: 65, cvdDayPrevQuote: 65, firstHourMissingSec: 8, lastPrice: 1005 });
    await h.cap.stop();
  });

  it('does nothing on weekends and never throws from onTick', async () => {
    const h = harness();
    const saturday = T('10:00') + 4 * 86_400_000;
    h.setNow(saturday); await h.cap.step(saturday);
    expect(h.cap.status().phase).toBe('IDLE');
    expect(() => h.cap.onTick({ instrumentId: 901 } as LiveTick)).not.toThrow();
  });
});

type Rec = { s: number; r: number; id: number; t: number | null; p: number; q: number | null; v: number | null; oi: number | null; b: [number, number, number][] | null; a: [number, number, number][] | null };
const rec = (s: number, r: number, p: number, q: number, v: number, bid: number, ask: number, t: number | null = r - 3): Rec =>
  ({ s, r, id: 901, t, p, q, v, oi: 1, b: [[bid, 100, 1]], a: [[ask, 100, 1]] });

describe('feed analysis (estimated CVD)', () => {
  it('classifies volume against the previous and the same tick quote, with the tick rule in between', () => {
    const a = new ContractAnalyzer(901, T('09:15'), T('10:15'));
    a.add(rec(1, T('09:15', 1), 100, 10, 1000, 99, 101));     // first tick: baseline only
    a.add(rec(2, T('09:15', 2), 101, 65, 1065, 100, 102));    // prev ask 101 → buy 65; same quote: between → tick rule up
    a.add(rec(3, T('09:15', 3), 100, 130, 1195, 99, 101));    // prev bid 100 → sell 130; same: between → down
    a.add(rec(4, T('09:15', 4), 100, 50, 1260, 99, 101));     // between both; tick rule: unchanged → last side (sell); Δv 65 ≠ q 50
    a.add(rec(5, T('09:15', 5), 100, 50, 1260, 99, 101));     // no volume change
    a.add(rec(6, T('09:15', 5), 100, 50, 1260, 99, 101));     // duplicate content
    a.add(rec(7, T('09:15', 6), 100, 5, 1250, 99, 101));      // volume_today decrease
    a.add(rec(8, T('09:15', 7), 100, 5, 1255, 99, 101, T('09:15', 1))); // trade time went back
    expect(a.prevQuote.sides).toMatchObject({ atAsk: 65, atBid: 130, tickRuleDown: 70 });
    expect(a.prevQuote.cvdFirstHour).toBe(65 - 130 - 65 - 5);
    expect(a.sameQuote.sides).toMatchObject({ tickRuleUp: 65, tickRuleDown: 200 });
    expect(a.volume).toBe(65 + 130 + 65 + 5);
    expect(a.singleTradeVolume).toBe(65 + 130 + 5);
    expect(a.duplicates).toBe(1);
    expect(a.decreases).toBe(1);
    expect(a.outOfOrder).toBe(1);
    expect(a.zeroDeltaTicks).toBe(2);
  });

  it('leaves volume that traded during a feed gap out of CVD', () => {
    const a = new ContractAnalyzer(901, T('09:15'), T('10:15'));
    a.add(rec(1, T('09:20'), 101, 65, 1000, 99, 101));
    a.add(rec(2, T('09:20', 45), 101, 65, 90_000, 99, 101)); // 45 s of unseen trades
    a.add(rec(3, T('09:20', 46), 101, 65, 90_065, 99, 101));
    expect(a.prevQuote.sides).toMatchObject({ gap: 89_000, atAsk: 65 });
    expect(a.prevQuote.cvdFirstHour).toBe(65);
    expect(a.volume).toBe(89_065);
  });

  it('compares per-minute volume with Sahi 1-minute candles', () => {
    const m = new Map([[T('09:16'), 1000], [T('09:17'), 950], [T('09:18'), 0]]);
    const c = compareMinutes(m, [[T('09:15'), 0, 0, 0, 0, 500], [T('09:16'), 0, 0, 0, 0, 1000], [T('09:17'), 0, 0, 0, 0, 1000], [T('09:18'), 0, 0, 0, 0, 10]], T('09:15'), T('15:30'), T('09:15'));
    expect(c.minutes).toBe(3);
    expect(c.capturedVolume).toBe(1950);
    expect(c.candleVolume).toBe(2010);
    expect(c.exactShare).toBeCloseTo(100 / 3);
    expect(c.within5PctShare).toBeCloseTo(200 / 3);
  });

  it('marks a session INVALID for Setup 1 when more than 60 s of the first hour has no futures tick, and answers the feed question', async () => {
    const h = harness();
    h.setNow(T('09:05')); await h.cap.step(h.now);
    let v = 0, s = 0;
    for (let sec = 0; sec < 3600; sec++) {
      if (sec >= 600 && sec < 700) continue; // 100 s hole
      v += 65;
      const at = T('09:15', sec, 100);
      h.cap.onTick(tick(901, at, sec % 2 ? 2_500_005 : 2_499_995, { volumeToday: v, lastTradeQty: 65, bestBuys: [{ price: 2_499_995, qty: 1, numOrders: 1 }], bestSells: [{ price: 2_500_005, qty: 1, numOrders: 1 }] }));
      s++;
    }
    h.setNow(T('15:31')); await h.cap.step(h.now);
    const minuteVol = new Map<number, number>();
    for (let sec = 1; sec < 3600; sec++) if (sec < 600 || sec >= 700) { const m = Math.floor((T('09:15', sec, 100) - 5) / 60_000) * 60_000; minuteVol.set(m, (minuteVol.get(m) ?? 0) + 65); }
    const a = await analyzeDay(path.join(tmp, DAY), { candles: async () => [...minuteVol].map(([m, vol]) => [m, 0, 0, 0, 0, vol]) });
    expect(s).toBe(3500);
    const p = a.contracts.find(c => c.primary)!;
    expect(p.firstHourMissingSec).toBe(100);
    expect(a.setup1.valid).toBe(false);
    expect(a.setup1.reason).toMatch(/INVALID/);
    expect(p.volumeTodayAtFirstTick).toBe(65);
    expect(p.singleTradeVolumePct).toBe(100);
    expect(p.minutes?.diffPct).toBe(0);
    expect(a.feed.answer).toBe('NO'); // only the missing-seconds check fails
    expect(a.feed.checks.filter(c => c.pass === false).map(c => c.name)).toEqual(['seconds missing 09:15–10:15']);
    expect(renderDayReport(a)).toContain('**NO**');
    expect(FEED_CRITERIA.maxFirstHourMissingSec).toBe(60);
  });

  it('Dhan consistency check waits for 20 sessions, then reports sign agreement and correlation', () => {
    const csv = path.join(tmp, 'dhan.csv');
    const days: DayAnalysis[] = [];
    const lines = ['date,contract,dhan_first_hour_cvd,notes'];
    for (let i = 0; i < 20; i++) {
      const day = `2027-02-${String(i + 1).padStart(2, '0')}`;
      const ours = (i % 4 === 0 ? -1 : 1) * (1000 + i * 100);
      days.push({ day, simulated: false, setup1: { valid: true }, contracts: [{ primary: true, symbol: 'NIFTY24FEBF', cvd: { firstHourPrevQuote: ours, firstHourSameQuote: ours, firstHourSignDiffers: i === 3 } }] } as unknown as DayAnalysis);
      lines.push(`${day},NIFTY24FEBF,${i === 1 ? -ours : ours * 2},`);
    }
    lines.push('2027-03-01,NIFTY24FEBF,,not entered yet');
    fs.writeFileSync(csv, lines.join('\n'));
    const rows = readDhanCsv(csv);
    expect(rows).toHaveLength(20);
    const few = summarizeDays(days.slice(0, 5), rows);
    expect(few.dhan.ready).toBe(false);
    expect(few.dhan.signAgreementPrevQuote).toBeNull();
    const all = summarizeDays(days, rows);
    expect(all.dhan.ready).toBe(true);
    expect(all.dhan.signAgreementPrevQuote).toBe(95);
    expect(all.firstHourSignDiffers).toEqual({ count: 1, of: 20 });
    expect(pearson([1, 2, 3], [2, 4, 6])).toBeCloseTo(1);
  });
});

describe('backup', () => {
  it('copies with SHA-256 verification, writes SHA256SUMS, skips unchanged files and never overwrites', async () => {
    const day = path.join(tmp, 'src', DAY);
    fs.mkdirSync(day, { recursive: true });
    fs.writeFileSync(path.join(day, 'fut_0915_1.ndjson.gz'), 'abc');
    const b1 = await backupDay(day, path.join(tmp, 'bak'));
    expect(b1).toMatchObject({ copied: 1, skipped: 0, mismatched: [] });
    expect(fs.readFileSync(path.join(tmp, 'bak', DAY, 'SHA256SUMS'), 'utf8')).toContain('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad  fut_0915_1.ndjson.gz');
    const b2 = await backupDay(day, path.join(tmp, 'bak'));
    expect(b2).toMatchObject({ copied: 0, skipped: 1 });
    fs.writeFileSync(path.join(tmp, 'bak', DAY, 'fut_0915_1.ndjson.gz'), 'different');
    await backupDay(day, path.join(tmp, 'bak'));
    expect(fs.readdirSync(path.join(tmp, 'bak', DAY)).filter(f => f.startsWith('fut_0915_1')).length).toBe(2);
    expect(fs.existsSync(path.join(day, 'fut_0915_1.ndjson.gz'))).toBe(true);
  });
});
