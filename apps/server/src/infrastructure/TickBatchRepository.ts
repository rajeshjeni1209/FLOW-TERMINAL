import type { LiveTick } from '@flow/shared';
import { sqliteDb } from '../db/database.js';

export class TickBatchRepository {
  private queue: LiveTick[] = [];
  private timer: NodeJS.Timeout;

  constructor() {
    this.timer = setInterval(() => this.flush(), 1000).unref();
  }

  enqueue(tick: LiveTick): void {
    this.queue.push(tick);
  }

  flush(): void {
    if (!this.queue.length) return;
    const batch = this.queue;
    this.queue = [];
    const insert = sqliteDb.prepare(`INSERT INTO ticks (instrument_id, exchange_segment, instrument_type, last_trade_price_paise, last_trade_time, received_at)
      VALUES (?, ?, ?, ?, ?, ?)`);
    sqliteDb.transaction(() => {
      for (const tick of batch) insert.run(tick.instrumentId, tick.exchangeSegment, tick.instrumentType, tick.lastTradePricePaise, tick.lastTradeTime, tick.receivedAt);
    })();
  }

  stop(): void { clearInterval(this.timer); this.flush(); }
}
