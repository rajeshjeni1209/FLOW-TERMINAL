import { isTickStale, istMinutes, type CandleFlow, type FootprintLevel, type LiveTick } from '@flow/shared';

const MAX_MINUTES = 400; // ≥ one session of 1-minute candles per instrument

/**
 * Per-minute order flow built from live QUOTE/DEPTH ticks (in memory; nothing is stored — this data has no history).
 * Buy/sell volume is ESTIMATED: the volume traded since the previous quote is a buy when the price is at/above the
 * previous best ask, a sell when at/below the previous best bid, and otherwise signed by the tick rule (price change;
 * an unchanged price keeps the last direction). Without depth levels only the tick rule applies.
 * The footprint puts that volume at the current last-traded price (the stream has quotes, not single trades).
 */
export class CandleFlowStore {
  private minutes = new Map<number, Map<number, CandleFlow>>();
  private prev = new Map<number, { price: number; volume: number; dir: number; bid: number | null; ask: number | null }>();
  private firstSeen = new Map<number, number>();

  add(tick: LiveTick): void {
    const q = tick.quote; if (!q) return;
    // Stale ticks (e.g. the snapshot Sahi sends on subscribe after the close) carry no new trades and must not create candles.
    if (isTickStale(tick, tick.receivedAt)) return;
    const id = tick.instrumentId, t = tick.lastTradeTime ?? tick.receivedAt;
    const minute = t - (t % 60_000);
    const price = q.lastTradePrice;
    const bids = q.bestBuys ?? [], asks = q.bestSells ?? [];
    const p = this.prev.get(id);
    let traded = 0, dir = p?.dir ?? 0, side = 0;
    if (p) {
      traded = Math.max(0, q.volumeToday - p.volume);
      if (price > p.price) dir = 1; else if (price < p.price) dir = -1;
      side = p.ask != null && price >= p.ask ? 1 : p.bid != null && price <= p.bid ? -1 : dir;
    }
    this.prev.set(id, { price, volume: q.volumeToday, dir, bid: bids[0]?.price ?? null, ask: asks[0]?.price ?? null });
    if (!this.firstSeen.has(id)) this.firstSeen.set(id, minute);
    const book = this.minutes.get(id) ?? this.minutes.set(id, new Map()).get(id)!;
    let c = book.get(minute);
    if (!c) {
      c = { time: minute, open: price, high: price, low: price, close: price, volume: 0, buyEst: 0, sellEst: 0, delta: 0, ticks: 0,
        bidTotal: 0, askTotal: 0, imbalance: null, bigBid: null, bigAsk: null, depth: false, levels: [] };
      book.set(minute, c);
      if (book.size > MAX_MINUTES) book.delete(book.keys().next().value!);
    }
    c.high = Math.max(c.high, price); c.low = Math.min(c.low, price); c.close = price; c.ticks++;
    c.volume += traded; if (side > 0) c.buyEst += traded; else if (side < 0) c.sellEst += traded;
    c.delta = c.buyEst - c.sellEst;
    if (traded > 0) {
      let lv = c.levels.find(l => l.price === price);
      if (!lv) { lv = { price, buy: 0, sell: 0, volume: 0 }; c.levels.push(lv); }
      lv.volume += traded; if (side > 0) lv.buy += traded; else if (side < 0) lv.sell += traded;
    }
    c.depth = c.depth || bids.length > 0 || asks.length > 0;
    c.bidTotal = bids.length ? bids.reduce((s, l) => s + l.qty, 0) : q.totalBuyQty;
    c.askTotal = asks.length ? asks.reduce((s, l) => s + l.qty, 0) : q.totalSellQty;
    c.imbalance = c.bidTotal + c.askTotal > 0 ? (c.bidTotal - c.askTotal) / (c.bidTotal + c.askTotal) : null;
    for (const l of bids) if (!c.bigBid || l.qty > c.bigBid.qty) c.bigBid = { price: l.price, qty: l.qty, at: t };
    for (const l of asks) if (!c.bigAsk || l.qty > c.bigAsk.qty) c.bigAsk = { price: l.price, qty: l.qty, at: t };
  }

  /** Candles in time order; '5m' merges minutes into 09:15-aligned 5-minute buckets. Footprint rows highest price first. */
  candles(instrumentId: number, size: '1m' | '5m'): CandleFlow[] {
    const copy = (c: CandleFlow): CandleFlow => ({ ...c, levels: c.levels.map(l => ({ ...l })) });
    const sortLevels = (c: CandleFlow) => { c.levels.sort((a, b) => b.price - a.price); return c; };
    const list = [...(this.minutes.get(instrumentId)?.values() ?? [])].sort((a, b) => a.time - b.time);
    if (size === '1m') return list.map(c => sortLevels(copy(c)));
    const out = new Map<number, CandleFlow>();
    for (const m of list) {
      const im = istMinutes(m.time); const start = m.time - ((im - 555) % 5 + 5) % 5 * 60_000;
      const b = out.get(start);
      if (!b) { out.set(start, { ...copy(m), time: start }); continue; }
      b.high = Math.max(b.high, m.high); b.low = Math.min(b.low, m.low); b.close = m.close;
      b.volume += m.volume; b.buyEst += m.buyEst; b.sellEst += m.sellEst; b.delta = b.buyEst - b.sellEst; b.ticks += m.ticks;
      b.bidTotal = m.bidTotal; b.askTotal = m.askTotal; b.imbalance = m.imbalance; b.depth = b.depth || m.depth;
      if (m.bigBid && (!b.bigBid || m.bigBid.qty > b.bigBid.qty)) b.bigBid = m.bigBid;
      if (m.bigAsk && (!b.bigAsk || m.bigAsk.qty > b.bigAsk.qty)) b.bigAsk = m.bigAsk;
      for (const l of m.levels) {
        const x = b.levels.find((y: FootprintLevel) => y.price === l.price);
        if (x) { x.buy += l.buy; x.sell += l.sell; x.volume += l.volume; } else b.levels.push({ ...l });
      }
    }
    return [...out.values()].map(sortLevels);
  }

  since(instrumentId: number): number | null { return this.firstSeen.get(instrumentId) ?? null; }
}
