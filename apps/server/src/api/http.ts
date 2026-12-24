import type { FastifyInstance } from 'fastify';
import type { Gateway } from './Gateway.js';
import type { SahiInstrumentProvider } from '../infrastructure/SahiInstrumentProvider.js';
import type { SahiMarketDataProvider } from '../infrastructure/SahiMarketDataProvider.js';
import type { SahiRestMarketDataProvider } from '../infrastructure/SahiRestMarketDataProvider.js';
import type { OrderFlowAnalytics } from '../application/OrderFlowAnalytics.js';
import type { AnalyticsEngine } from '../application/AnalyticsEngine.js';
import type { PaperTradingEngine } from '../application/PaperTradingEngine.js';
import type { BacktestEngine } from '../application/BacktestEngine.js';
import type { StrategyService } from '../strategy/service.js';
import type { BacktestService } from '../backtest/service.js';
import type { ForwardRunner } from '../forward/runner.js';
import type { MarketFlowService } from '../marketflow/service.js';
import type { HeatmapService } from '../heatmap/service.js';
import type { OrderBlockService } from '../analysis/orderBlockService.js';
import type { SettingsStore } from '../settings/settings.js';
import type { CandleFlowStore } from '../application/CandleFlowStore.js';
import type { AutoPaperEngine } from '../autopaper/engine.js';
import type { StraddleEngine } from '../straddle/engine.js';
import type { BreakOiEngine } from '../breakoi/engine.js';

/** Everything route modules need; built once in index.ts. */
export interface AppContext {
  instruments: SahiInstrumentProvider;
  stream: SahiMarketDataProvider;
  rest: SahiRestMarketDataProvider;
  gateway: Gateway;
  orderFlow: OrderFlowAnalytics;
  analytics: AnalyticsEngine;
  paper: PaperTradingEngine;
  backtester: BacktestEngine;
  strategies: StrategyService;
  backtests: BacktestService;
  forward: ForwardRunner;
  marketFlow: MarketFlowService;
  heatmap: HeatmapService;
  orderBlocks: OrderBlockService;
  settings: SettingsStore;
  /** Live per-candle order flow (estimated buy/sell, visible book) for streamed instruments. */
  candleFlow: CandleFlowStore;
  autoPaper: AutoPaperEngine;
  /** Expiry-day short straddle, PAPER only. */
  straddle: StraddleEngine;
  /** Morning-range break + OI confirmation, selling the break-side option, PAPER only. */
  breakOi: BreakOiEngine;
}

export type RouteModule = (app: FastifyInstance, ctx: AppContext) => void;

/** Thrown from handlers; the error handler turns it into `{ error }` with this status. */
export class HttpError extends Error {
  /** Optional structured detail (e.g. validation errors) returned as `details`. */
  details?: string[];
  constructor(public readonly statusCode: number, message: string) { super(message); }
}

export function parseId(value: unknown, name = 'id'): number {
  const id = Number(value);
  if (value === undefined || value === '' || !Number.isSafeInteger(id)) throw new HttpError(400, `${name} must be an integer`);
  return id;
}

export function parseIdList(raw: unknown, max = 100): number[] {
  const ids = typeof raw === 'string' ? [...new Set(raw.split(',').map(Number).filter(Number.isSafeInteger))] : [];
  if (!ids.length || ids.length > max) throw new HttpError(400, `Provide 1 to ${max} comma-separated instrument IDs`);
  return ids;
}
