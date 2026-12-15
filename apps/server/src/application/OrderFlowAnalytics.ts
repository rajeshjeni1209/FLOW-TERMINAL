import { isTickStale, type LiveTick, type OrderFlowSnapshot } from '@flow/shared';

export type { OrderFlowSnapshot };

export class OrderFlowAnalytics {
  private previous = new Map<number, LiveTick>();
  private cvd = new Map<number, number>();
  private direction = new Map<number, number>();
  private snapshots = new Map<number, OrderFlowSnapshot>();

  update(tick: LiveTick): OrderFlowSnapshot {
    const prior = this.previous.get(tick.instrumentId);
    const quote = tick.quote;
    const bidQty = quote?.bestBuys?.reduce((sum, level) => sum + level.qty, 0) ?? quote?.totalBuyQty ?? 0;
    const askQty = quote?.bestSells?.reduce((sum, level) => sum + level.qty, 0) ?? quote?.totalSellQty ?? 0;
    const topBidQty = quote?.bestBuys?.[0]?.qty ?? 0;
    const topAskQty = quote?.bestSells?.[0]?.qty ?? 0;

    // ESTIMATE via the tick rule: volume traded since the previous quote is signed by price direction
    // (unchanged price keeps the last direction). Repeated quotes with no new volume add nothing.
    let estimatedCvd = this.cvd.get(tick.instrumentId) ?? 0;
    if (prior?.quote && quote) {
      const tradedQty = Math.max(0, quote.volumeToday - prior.quote.volumeToday);
      let direction = this.direction.get(tick.instrumentId) ?? 0;
      if (quote.lastTradePrice > prior.quote.lastTradePrice) direction = 1;
      else if (quote.lastTradePrice < prior.quote.lastTradePrice) direction = -1;
      this.direction.set(tick.instrumentId, direction);
      estimatedCvd += direction * tradedQty;
    }
    this.cvd.set(tick.instrumentId, estimatedCvd);
    this.previous.set(tick.instrumentId, tick);

    const denominator = bidQty + askQty;
    const snapshot: OrderFlowSnapshot = {
      instrumentId: tick.instrumentId,
      receivedAt: tick.receivedAt,
      stale: isTickStale(tick),
      bidQty,
      askQty,
      bidAskImbalance: denominator > 0 ? (bidQty - askQty) / denominator : null,
      topBidQty,
      topAskQty,
      totalVolumeToday: quote?.volumeToday ?? 0,
      lastTradeQty: quote?.lastTradeQty ?? 0,
      estimatedCvd,
      cvdLabel: 'ESTIMATED',
      footprintAvailable: false
    };
    this.snapshots.set(tick.instrumentId, snapshot);
    return snapshot;
  }

  getSnapshot(ids: number[]): OrderFlowSnapshot[] {
    return ids.map(id => this.snapshots.get(id)).filter((value): value is OrderFlowSnapshot => Boolean(value));
  }
}
