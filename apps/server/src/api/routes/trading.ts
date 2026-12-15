import { isCandleSize } from '@flow/shared';
import { sqliteDb } from '../../db/database.js';
import { PaperOrderError, PaperTradingEngine } from '../../application/PaperTradingEngine.js';
import type { CandleRow } from '../../application/AnalyticsEngine.js';
import { HttpError, parseId, type RouteModule } from '../http.js';

const loadCandles = (instrumentId: number, size: string, limit: number) => (sqliteDb.prepare(`SELECT timestamp,open,high,low,close,volume FROM candles
  WHERE instrument_id=? AND size=? ORDER BY timestamp DESC LIMIT ?`).all(instrumentId, size, limit) as CandleRow[]).reverse();

/** Analytics, alerts, paper trading, journal and backtests. Paper orders are simulated locally — never sent to a broker. */
export const tradingRoutes: RouteModule = (app, { analytics, paper, backtester, gateway, instruments }) => {
  app.get('/api/analytics/:id', async (request) => {
    const id = parseId((request.params as { id: string }).id);
    const size = (request.query as { size?: string }).size ?? '1d';
    if (!isCandleSize(size)) throw new HttpError(400, 'Invalid size');
    const candles = loadCandles(id, size, 250);
    const result = analytics.analyze(id, candles, candles.length === 0);
    sqliteDb.prepare(`INSERT INTO analytics_signals(instrument_id,direction,score,reasons,invalidation,computed_at) VALUES(?,?,?,?,?,?)`)
      .run(id, result.direction, result.score, JSON.stringify(result.reasons), result.invalidation, Date.now());
    return result;
  });

  app.post<{ Body: { instrumentId?: unknown; condition?: unknown } }>('/api/alerts', async (request) => {
    const instrumentId = parseId(request.body?.instrumentId, 'instrumentId');
    if (!request.body?.condition) throw new HttpError(400, 'condition is required');
    const result = sqliteDb.prepare(`INSERT INTO alerts(instrument_id,condition_json,enabled,created_at) VALUES(?,?,1,?)`).run(instrumentId, JSON.stringify(request.body.condition), Date.now());
    return { id: Number(result.lastInsertRowid), instrumentId };
  });
  app.get('/api/alerts', async () => sqliteDb.prepare(`SELECT id,instrument_id AS instrumentId,condition_json AS conditionJson,enabled,created_at AS createdAt FROM alerts ORDER BY created_at DESC`).all());

  app.get('/api/paper/account', async () => paper.getAccount());

  // Fills only at the latest *fresh* live LTP from the tick stream; the client cannot choose the price.
  app.post<{ Body: { instrumentId?: unknown; side?: unknown; quantity?: unknown } }>('/api/paper/orders', async (request) => {
    const instrumentId = parseId(request.body?.instrumentId, 'instrumentId');
    const side = request.body?.side;
    const quantity = Number(request.body?.quantity);
    if (side !== 'BUY' && side !== 'SELL') throw new HttpError(400, 'side must be BUY or SELL');
    const instrument = await instruments.getById(instrumentId);
    if (!instrument) throw new HttpError(404, 'Instrument not found in local scrip master');
    const lotError = PaperTradingEngine.validateLot(quantity, instrument.lotSize);
    if (lotError) throw new HttpError(400, lotError);
    const tick = gateway.latestTick(instrumentId);
    if (!tick || tick.stale) throw new HttpError(409, 'No fresh live price for this instrument — paper fills are disabled while data is stale');
    try { return paper.placePaperOrder(instrumentId, side, quantity, tick.lastTradePricePaise); }
    catch (error) { if (error instanceof PaperOrderError) throw new HttpError(400, error.message); throw error; }
  });

  app.get('/api/journal', async () => paper.getJournal());
  app.post<{ Body: { instrumentId?: unknown; thesis?: string; action?: string } }>('/api/journal', async (request) => {
    const instrumentId = parseId(request.body?.instrumentId, 'instrumentId');
    if (!request.body?.thesis?.trim() || !request.body?.action?.trim()) throw new HttpError(400, 'thesis and action are required');
    paper.addJournal(instrumentId, request.body.thesis, request.body.action);
    return { ok: true };
  });

  app.get('/api/performance', async () => {
    const account = paper.getAccount();
    const { count } = sqliteDb.prepare(`SELECT COUNT(*) AS count FROM paper_orders`).get() as { count: number };
    return { ...account, netCashPaise: account.cashPaise - account.startingCashPaise, paperOrderCount: count, liveOrderCount: 0, realOrdersEnabled: false };
  });

  app.post<{ Body: { instrumentId?: unknown; size?: unknown } }>('/api/backtest', async (request) => {
    const instrumentId = parseId(request.body?.instrumentId, 'instrumentId');
    const size = request.body?.size ?? '1d';
    if (!isCandleSize(size)) throw new HttpError(400, 'Invalid size');
    const result = backtester.run(instrumentId, size, loadCandles(instrumentId, size, 2500));
    sqliteDb.prepare(`INSERT INTO backtest_runs(instrument_id,size,parameters_json,result_json,created_at) VALUES(?,?,?,?,?)`)
      .run(instrumentId, size, JSON.stringify({ strategy: 'EMA_9_20_CROSS', fill: 'NEXT_OPEN' }), JSON.stringify(result), Date.now());
    return result;
  });
};
