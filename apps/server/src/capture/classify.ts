/**
 * Volume that arrives after this long without a tick traded unseen (reconnect, stall). One price cannot say who was the
 * aggressor for all of it, so it is counted as `gap` volume and left out of CVD. Fixed 2026-12-29, before any live data.
 */
export const GAP_UNCLASSIFIED_MS = 5000;

export interface SideVolumes { gap: number; atAsk: number; atBid: number; tickRuleUp: number; tickRuleDown: number; unclassified: number; noQuote: number }
const emptySides = (): SideVolumes => ({ gap: 0, atAsk: 0, atBid: 0, tickRuleUp: 0, tickRuleDown: 0, unclassified: 0, noQuote: 0 });

/** Splits volume into buy/sell by price vs a quote, else by the tick rule. An ESTIMATE: Sahi sends no aggressor side. */
export class Classifier {
  sides = emptySides();
  cvdFirstHour = 0;
  cvdDay = 0;
  private lastTradePx: number | null = null;
  private lastSide: 1 | -1 | 0 = 0;

  /** The first tick's price is the tick-rule reference for the first classified trade. */
  seed(price: number): void { if (this.lastTradePx == null) this.lastTradePx = price; }

  /** Volume seen only as a jump after a feed gap: recorded, never assigned to a side. */
  addGap(dv: number, price: number): void { this.sides.gap += dv; this.lastTradePx = price; }

  add(dv: number, price: number, bid: number | null, ask: number | null, firstHour: boolean): void {
    let side: 1 | -1 | 0 = 0;
    if (bid != null && ask != null && price >= ask) { side = 1; this.sides.atAsk += dv; }
    else if (bid != null && ask != null && price <= bid) { side = -1; this.sides.atBid += dv; }
    else {
      if (bid == null || ask == null) this.sides.noQuote += dv;
      side = this.lastTradePx == null ? 0 : price > this.lastTradePx ? 1 : price < this.lastTradePx ? -1 : this.lastSide;
      if (side === 1) this.sides.tickRuleUp += dv; else if (side === -1) this.sides.tickRuleDown += dv; else this.sides.unclassified += dv;
    }
    if (side !== 0) this.lastSide = side;
    this.lastTradePx = price;
    this.cvdDay += side * dv;
    if (firstHour) this.cvdFirstHour += side * dv;
  }
}
