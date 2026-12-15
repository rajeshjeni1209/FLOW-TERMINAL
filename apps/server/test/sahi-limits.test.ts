import { describe, expect, it } from 'vitest';
import { SahiRateLimiter, bucketFor, inBackground, currentPriority, retryRateLimited } from '../src/infrastructure/SahiRateLimiter.js';
import { effectiveModes, planSubscriptionChange } from '../src/infrastructure/SahiMarketDataProvider.js';

describe('SahiRateLimiter', () => {
  it('maps paths to endpoint families', () => {
    expect(bucketFor('/v1/marketdata/quotes?i=1')).toBe('quotes');
    expect(bucketFor('/v1/marketdata/candles?x')).toBe('candles');
    expect(bucketFor('/v1/marketdata/optionchain/expiries?x')).toBe('optionchain');
    expect(bucketFor('/v1/other')).toBe('other');
  });

  it('spaces request starts by the bucket gap and serves interactive before background', async () => {
    const limiter = new SahiRateLimiter({ quotes: 40, candles: 40, optionchain: 40, other: 40 });
    const order: string[] = [];
    const started: number[] = [];
    const t0 = Date.now();
    const run = (name: string, priority: 'interactive' | 'background') =>
      limiter.acquire('candles', priority).then(() => { order.push(name); started.push(Date.now() - t0); });
    await Promise.all([run('first', 'interactive'), run('bg1', 'background'), run('bg2', 'background'), run('ui', 'interactive')]);
    expect(order).toEqual(['first', 'ui', 'bg1', 'bg2']);
    for (let i = 1; i < started.length; i++) expect(started[i] - started[i - 1]).toBeGreaterThanOrEqual(35);
  });

  it('holds a bucket after a 429 penalty', async () => {
    const limiter = new SahiRateLimiter({ quotes: 1, candles: 1, optionchain: 1, other: 1 });
    limiter.penalize('quotes', 60);
    const t0 = Date.now();
    await limiter.acquire('quotes');
    expect(Date.now() - t0).toBeGreaterThanOrEqual(55);
  });

  it('retryRateLimited waits and retries on 429, rethrows other errors and gives up after the last wait', async () => {
    let calls = 0;
    const waits: number[] = [];
    const flaky = async () => { calls++; if (calls < 3) throw Object.assign(new Error('rate limit'), { status: 429 }); return currentPriority(); };
    expect(await retryRateLimited(flaky, ms => waits.push(ms), [1, 2, 3])).toBe('background');
    expect(calls).toBe(3);
    expect(waits).toEqual([1, 2]);

    await expect(retryRateLimited(async () => { throw Object.assign(new Error('bad'), { status: 400 }); }, undefined, [1])).rejects.toThrow('bad');
    let net = 0;
    expect(await retryRateLimited(async () => { if (net++ === 0) throw new TypeError('fetch failed'); return 'ok'; }, undefined, [1])).toBe('ok');
    let n = 0;
    await expect(retryRateLimited(async () => { n++; throw Object.assign(new Error('still limited'), { status: 429 }); }, undefined, [1, 1])).rejects.toThrow('still limited');
    expect(n).toBe(3);
  });

  it('marks work inside inBackground as background priority', async () => {
    expect(currentPriority()).toBe('interactive');
    expect(await inBackground(async () => { await Promise.resolve(); return currentPriority(); })).toBe('background');
  });
});

describe('stream subscriptions per instrument', () => {
  it('keeps pinned instruments in their own mode and gives shared ones the richer mode', () => {
    const pinned = new Map([[1, 'QUOTE' as const], [2, 'QUOTE' as const]]);
    const modes = effectiveModes(pinned, [2, 3], 'DEPTH');
    expect([...modes]).toEqual([[1, 'QUOTE'], [2, 'DEPTH'], [3, 'DEPTH']]);
    expect([...effectiveModes(pinned, [1], 'LTP')]).toEqual([[1, 'QUOTE'], [2, 'QUOTE']]);
  });

  it('caps the total, pinned first', () => {
    const pinned = new Map([[1, 'QUOTE' as const], [2, 'QUOTE' as const]]);
    expect([...effectiveModes(pinned, [3, 4], 'LTP', 3).keys()]).toEqual([1, 2, 3]);
  });

  it('plans unsubscribe / subscribe / mode change between two states', () => {
    const before = new Map([[1, 'QUOTE' as const], [2, 'LTP' as const], [3, 'QUOTE' as const]]);
    const after = new Map([[1, 'QUOTE' as const], [2, 'DEPTH' as const], [4, 'QUOTE' as const]]);
    const plan = planSubscriptionChange(before, after);
    expect(plan.unsubscribe).toEqual([3]);
    expect([...plan.subscribe]).toEqual([['QUOTE', [4]]]);
    expect([...plan.modeChange]).toEqual([['DEPTH', [2]]]);
  });
});
