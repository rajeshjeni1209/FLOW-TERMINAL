import { isTickStale, istMinutes, type CandleFlow, type LiveTick } from '@flow/shared';

const MAX_MINUTES = 400; // ≥ one session of 1-minute candles per instrument

/**
 * Per-minute order flow built from live QUOTE/DEPTH ticks (in memory; nothing is stored — this data has no history).
 * Buy/sell volume is ESTIMATED with the tick rule, exactly like OrderFlowAnalytics' CVD: the volume traded since the
 * previous quote is signed by the price change (an unchanged price keeps the last direction).
 */
export class CandleFlowStore {
  private minutes = new Map<number, Map<number, CandleFlow>>();
  private prev = new Map<number, { price: number; volume: number; dir: number }>();
  private firstSeen = new Map<number, number>();

  add(tick: LiveTick): void {
    const q = tick.quote; if (!q) return;
    // Stale ticks (e.g. the snapshot Sahi sends on subscribe after the close) carry no new trades and must not create candles.
    if (isTickStale(tick, tick.receivedAt)) return;
    const id = tick.instrumentId, t = tick.lastTradeTime ?? tick.receivedAt;
    const minute = t - (t % 60_000);
    const p = this.prev.get(id);
    let traded = 0, dir = p?.dir ?? 0;
    if (p) {
      traded = Math.max(0, q.volumeToday - p.volume);
      if (q.lastTradePrice > p.price) dir = 1; else if (q.lastTradePrice < p.price) dir = -1;
    }
    this.prev.set(id, { price: q.lastTradePrice, volume: q.volumeToday, dir });
    if (!this.firstSeen.has(id)) this.firstSeen.set(id, minute);
    const book = this.minutes.get(id) ?? this.minutes.set(id, new Map()).get(id)!;
    const price = q.lastTradePrice;
    let c = book.get(minute);
    if (!c) {
      c = { time: minute, open: price, high: price, low: price, close: price, volume: 0, buyEst: 0, sellEst: 0, delta: 0, ticks: 0,
        bidTotal: 0, askTotal: 0, imbalance: null, bigBid: null, bigAsk: null, depth: false };
      book.set(minute, c);
      if (book.size > MAX_MINUTES) book.delete(book.keys().next().value!);
    }
    c.high = Math.max(c.high, price); c.low = Math.min(c.low, price); c.close = price; c.ticks++;
    c.volume += traded; if (dir > 0) c.buyEst += traded; else if (dir < 0) c.sellEst += traded;
    c.delta = c.buyEst - c.sellEst;
    const bids = q.bestBuys ?? [], asks = q.bestSells ?? [];
    c.depth = c.depth || bids.length > 0 || asks.length > 0;
    c.bidTotal = bids.length ? bids.reduce((s, l) => s + l.qty, 0) : q.totalBuyQty;
    c.askTotal = asks.length ? asks.reduce((s, l) => s + l.qty, 0) : q.totalSellQty;
    c.imbalance = c.bidTotal + c.askTotal > 0 ? (c.bidTotal - c.askTotal) / (c.bidTotal + c.askTotal) : null;
    for (const l of bids) if (!c.bigBid || l.qty > c.bigBid.qty) c.bigBid = { price: l.price, qty: l.qty, at: t };
    for (const l of asks) if (!c.bigAsk || l.qty > c.bigAsk.qty) c.bigAsk = { price: l.price, qty: l.qty, at: t };
  }

  /** Candles in time order; '5m' merges minutes into 09:15-aligned 5-minute buckets. */
  candles(instrumentId: number, size: '1m' | '5m'): CandleFlow[] {
    const list = [...(this.minutes.get(instrumentId)?.values() ?? [])].sort((a, b) => a.time - b.time);
    if (size === '1m') return list.map(c => ({ ...c }));
    const out = new Map<number, CandleFlow>();
    for (const m of list) {
      const im = istMinutes(m.time); const start = m.time - ((im - 555) % 5 + 5) % 5 * 60_000;
      const b = out.get(start);
      if (!b) { out.set(start, { ...m, time: start }); continue; }
      b.high = Math.max(b.high, m.high); b.low = Math.min(b.low, m.low); b.close = m.close;
      b.volume += m.volume; b.buyEst += m.buyEst; b.sellEst += m.sellEst; b.delta = b.buyEst - b.sellEst; b.ticks += m.ticks;
      b.bidTotal = m.bidTotal; b.askTotal = m.askTotal; b.imbalance = m.imbalance; b.depth = b.depth || m.depth;
      if (m.bigBid && (!b.bigBid || m.bigBid.qty > b.bigBid.qty)) b.bigBid = m.bigBid;
      if (m.bigAsk && (!b.bigAsk || m.bigAsk.qty > b.bigAsk.qty)) b.bigAsk = m.bigAsk;
    }
    return [...out.values()];
  }

  since(instrumentId: number): number | null { return this.firstSeen.get(instrumentId) ?? null; }
}
