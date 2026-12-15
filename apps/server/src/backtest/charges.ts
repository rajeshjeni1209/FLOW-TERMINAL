import type { ChargesConfig } from '@flow/shared';

/*
 * Approximate Indian F&O / equity-intraday charges (statutory rates as generally published from Oct 2024,
 * plus a typical ₹20 flat broker fee). UNVERIFIED for Sahi specifically — brokerage and exchange fees
 * differ by broker and exchange (NSE vs BSE). Every value is overridable per backtest.
 */
export const CHARGE_PRESETS: Record<ChargesConfig['preset'], ChargesConfig> = {
  FUTURES:         { preset: 'FUTURES',         brokeragePerOrder: 20, sttSellPct: 0.02,  exchangeTxnPct: 0.00173, sebiPerCrore: 10, stampBuyPct: 0.002, gstPct: 18 },
  OPTIONS:         { preset: 'OPTIONS',         brokeragePerOrder: 20, sttSellPct: 0.1,   exchangeTxnPct: 0.03503, sebiPerCrore: 10, stampBuyPct: 0.003, gstPct: 18 },
  EQUITY_INTRADAY: { preset: 'EQUITY_INTRADAY', brokeragePerOrder: 20, brokerageCapPct: 0.03, sttSellPct: 0.025, exchangeTxnPct: 0.00297, sebiPerCrore: 10, stampBuyPct: 0.003, gstPct: 18 },
  CUSTOM:          { preset: 'CUSTOM',          brokeragePerOrder: 20, sttSellPct: 0.02,  exchangeTxnPct: 0.00173, sebiPerCrore: 10, stampBuyPct: 0.002, gstPct: 18 },
  NONE:            { preset: 'NONE',            brokeragePerOrder: 0,  sttSellPct: 0,     exchangeTxnPct: 0,       sebiPerCrore: 0,  stampBuyPct: 0,     gstPct: 0 }
};

/** Charges in rupees for one executed order. `pricePaise` is the fill price. */
export function orderCharges(c: ChargesConfig, side: 'BUY' | 'SELL', pricePaise: number, quantity: number): number {
  const turnover = (pricePaise / 100) * quantity;
  const brokerage = quantity <= 0 ? 0 : c.brokerageCapPct != null ? Math.min(c.brokeragePerOrder, turnover * c.brokerageCapPct / 100) : c.brokeragePerOrder;
  const stt = side === 'SELL' ? turnover * c.sttSellPct / 100 : 0;
  const exchange = turnover * c.exchangeTxnPct / 100;
  const sebi = turnover * c.sebiPerCrore / 1e7;
  const stamp = side === 'BUY' ? turnover * c.stampBuyPct / 100 : 0;
  const gst = (brokerage + exchange + sebi) * c.gstPct / 100;
  return brokerage + stt + exchange + sebi + stamp + gst;
}

/** Round-trip charges: a long buys then sells; a short sells then buys. */
export function roundTripCharges(c: ChargesConfig, direction: 'BULLISH' | 'BEARISH', entryPaise: number, exitPaise: number, quantity: number): number {
  return direction === 'BULLISH'
    ? orderCharges(c, 'BUY', entryPaise, quantity) + orderCharges(c, 'SELL', exitPaise, quantity)
    : orderCharges(c, 'SELL', entryPaise, quantity) + orderCharges(c, 'BUY', exitPaise, quantity);
}
