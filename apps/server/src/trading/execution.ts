/*
 * One execution interface for every mode (BACKTEST / PAPER / APPROVAL / LIVE). The strategy and the risk engine
 * never know which one they talk to. Implementations: backtest (candles), paper (live ticks, simulated fills),
 * approval (queues each order for the user, then delegates to live), live (Sahi orders — built last, gated).
 *
 * Sahi facts this interface is shaped around (docs.sahi.com, 2026-12-15):
 *  - order types MKT / LMT / SL-LMT / SL-MKT (trigger_price); products C / I / M / F; MKT orders carry market protection;
 *  - NO client order id / idempotency key, and a timed-out POST may have reached the exchange → after a timeout,
 *    reconcile against GET /v1/orders before any retry;
 *  - no bracket / OCO → the engine cancels the sibling (stop ↔ target) itself;
 *  - positions do not reference orders → the engine keeps its own ledger and only trades instruments it can account for;
 *  - order writes require orders.write scope AND a registered static IP (403 IP_NOT_ALLOWED otherwise).
 */

export type OrderSide = 'BUY' | 'SELL';
export type OrderType = 'MKT' | 'LMT' | 'SL-MKT' | 'SL-LMT';
export type OrderStatus = 'PENDING' | 'OPEN' | 'PARTIAL' | 'FILLED' | 'CANCELLED' | 'REJECTED' | 'UNKNOWN';

export interface OrderRequest {
  /** Internal id, generated and persisted BEFORE the order is sent (de-duplication key). */
  internalId: string;
  instrumentId: number;
  symbol: string;
  exchangeSegment: string;
  side: OrderSide;
  qty: number;
  type: OrderType;
  /** Paise; LMT / SL-LMT price. */
  price?: number;
  /** Paise; SL-MKT / SL-LMT trigger. */
  triggerPrice?: number;
  product: 'I' | 'C' | 'M';
  /** What this order is for in the trade. */
  role: 'ENTRY' | 'STOP' | 'TARGET' | 'EXIT';
}

export interface OrderState {
  internalId: string;
  brokerOrderId: string | null;
  status: OrderStatus;
  filledQty: number;
  avgPrice: number | null;
  rejectReason: string | null;
  updatedAt: number;
}

export interface BrokerPosition { instrumentId: number; netQty: number; avgPrice: number | null }

export interface ExecutionProvider {
  readonly mode: 'BACKTEST' | 'PAPER' | 'APPROVAL' | 'LIVE';
  place(order: OrderRequest): Promise<OrderState>;
  /** Modify price/trigger/qty of an open order (stop resize after a partial fill). */
  modify(internalId: string, changes: Partial<Pick<OrderRequest, 'qty' | 'price' | 'triggerPrice'>>): Promise<OrderState>;
  cancel(internalId: string): Promise<OrderState>;
  /** Today's orders as the broker sees them (for reconciliation after timeouts and restarts). */
  orderBook(): Promise<OrderState[]>;
  positions(): Promise<BrokerPosition[]>;
  /** Rupees available for a new intraday order. */
  availableFunds(): Promise<number>;
  /** Max quantity the broker margin check allows for this order, or null when not applicable (backtest/paper). */
  maxQtyByMargin(order: Omit<OrderRequest, 'internalId' | 'role'>): Promise<number | null>;
  /** Subscribe to order updates (fills, rejections). Returns an unsubscribe function. */
  onUpdate(listener: (state: OrderState) => void): () => void;
}
