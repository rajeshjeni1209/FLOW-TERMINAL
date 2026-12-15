import { AsyncLocalStorage } from 'node:async_hooks';

/*
 * One pacer for every Sahi REST call. Sahi does not document its request limits; observed 2026-12-15:
 * candles → 429 at ~1.5 req/s, quotes → 429 on a second request ~0.5 s after the first. Each endpoint family
 * gets a minimum gap between request starts. Interactive requests (UI) go ahead of background jobs
 * (Market Flow backfill, scanner); background work opts in with `inBackground`.
 */

export type RequestPriority = 'interactive' | 'background';
const priorityContext = new AsyncLocalStorage<RequestPriority>();

/** Run `task` with background priority for every Sahi request it makes. */
export const inBackground = <T>(task: () => Promise<T>): Promise<T> => priorityContext.run('background', task);
export const currentPriority = (): RequestPriority => priorityContext.getStore() ?? 'interactive';

/** Waits used by `retryRateLimited`: other processes (CLI tools, other apps on the same key) share Sahi's limit. */
export const BACKGROUND_BACKOFF_MS = [5_000, 10_000, 20_000, 40_000, 60_000];

/**
 * For background jobs: run `task` in background priority; on a Sahi 429 or a network failure wait (5 s → 60 s) and
 * try again instead of aborting the whole job. Any other error is thrown at once.
 */
export async function retryRateLimited<T>(task: () => Promise<T>, onWait?: (ms: number) => void, delays = BACKGROUND_BACKOFF_MS): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await inBackground(task); }
    catch (error) {
      // 429 = Sahi rate limit; "fetch failed" (TypeError) = a dropped connection / DNS blip. Both are worth waiting out.
      const retryable = (error as { status?: number }).status === 429 || (error instanceof TypeError && /fetch failed/i.test(error.message));
      if (!retryable || attempt >= delays.length) throw error;
      onWait?.(delays[attempt]);
      await new Promise(r => setTimeout(r, delays[attempt]));
    }
  }
}

export type Bucket = 'quotes' | 'candles' | 'optionchain' | 'other';

/** Minimum ms between request starts per family. Conservative versions of the observed limits. */
export const DEFAULT_GAPS_MS: Record<Bucket, number> = { quotes: 1100, candles: 800, optionchain: 1100, other: 1000 };

export function bucketFor(path: string): Bucket {
  if (path.startsWith('/v1/marketdata/quotes') || path.startsWith('/v1/marketdata/ltp')) return 'quotes';
  if (path.startsWith('/v1/marketdata/candles')) return 'candles';
  if (path.startsWith('/v1/marketdata/optionchain')) return 'optionchain';
  return 'other';
}

interface Waiter { priority: RequestPriority; resolve: () => void }

export class SahiRateLimiter {
  private nextStart = new Map<Bucket, number>();
  private queues = new Map<Bucket, Waiter[]>();
  private timers = new Map<Bucket, NodeJS.Timeout>();

  constructor(private gaps: Record<Bucket, number> = DEFAULT_GAPS_MS, private now: () => number = Date.now) {}

  /** Resolves when a request in `bucket` may start. Interactive waiters are served before background ones. */
  acquire(bucket: Bucket, priority: RequestPriority = currentPriority()): Promise<void> {
    return new Promise(resolve => {
      const queue = this.queues.get(bucket) ?? [];
      const waiter = { priority, resolve };
      if (priority === 'interactive') {
        const firstBackground = queue.findIndex(w => w.priority === 'background');
        queue.splice(firstBackground === -1 ? queue.length : firstBackground, 0, waiter);
      } else queue.push(waiter);
      this.queues.set(bucket, queue);
      this.pump(bucket);
    });
  }

  /** After a 429: hold the whole bucket for `ms`. */
  penalize(bucket: Bucket, ms: number): void {
    this.nextStart.set(bucket, Math.max(this.nextStart.get(bucket) ?? 0, this.now() + ms));
  }

  pending(bucket: Bucket): { interactive: number; background: number } {
    const queue = this.queues.get(bucket) ?? [];
    const background = queue.filter(w => w.priority === 'background').length;
    return { interactive: queue.length - background, background };
  }

  private pump(bucket: Bucket): void {
    if (this.timers.has(bucket)) return;
    const queue = this.queues.get(bucket);
    if (!queue?.length) return;
    const wait = (this.nextStart.get(bucket) ?? 0) - this.now();
    if (wait > 0) {
      const timer = setTimeout(() => { this.timers.delete(bucket); this.pump(bucket); }, wait);
      timer.unref();
      this.timers.set(bucket, timer);
      return;
    }
    const waiter = queue.shift()!;
    this.nextStart.set(bucket, this.now() + this.gaps[bucket]);
    waiter.resolve();
    this.pump(bucket);
  }
}
