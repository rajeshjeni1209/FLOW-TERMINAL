import { isCandleSize, isStreamMode } from '@flow/shared';
import { sqliteDb } from '../../db/database.js';
import { HttpError, parseId, parseIdList, type RouteModule } from '../http.js';

export const marketRoutes: RouteModule = (app, { instruments, stream, rest, orderFlow, gateway, candleFlow }) => {
  app.get('/api/instruments', async (request) => {
    const q = (request.query as { q?: string }).q?.trim() ?? '';
    return q ? instruments.search(q, 30) : [];
  });

  app.get('/api/instruments/:id', async (request) => {
    const instrument = await instruments.getById(parseId((request.params as { id: string }).id));
    if (!instrument) throw new HttpError(404, 'Instrument not found in local scrip master');
    return instrument;
  });

  app.post('/api/instruments/refresh', async () => ({ imported: await instruments.refreshIfStale(true) }));

  app.get('/api/discovery/underlyings', async () => sqliteDb.prepare(`SELECT id, symbol, company_name AS companyName
    FROM instruments WHERE instrument_type IN ('IDX','STK','ETF') ORDER BY symbol, company_name LIMIT 500`).all());

  app.get('/api/discovery/options', async (request) => {
    const underlyingId = parseId((request.query as { underlying_id?: string }).underlying_id, 'underlying_id');
    const underlying = sqliteDb.prepare(`SELECT underlying_symbol FROM instruments WHERE id=?`).get(underlyingId) as { underlying_symbol: string | null } | undefined;
    if (!underlying?.underlying_symbol) return [];
    return sqliteDb.prepare(`SELECT id, symbol, option_type AS optionType, expiry_date AS expiryDate, strike_price AS strikePrice
      FROM instruments WHERE underlying_symbol=? AND instrument_type LIKE 'OPT%' ORDER BY expiry_date, strike_price, option_type`).all(underlying.underlying_symbol);
  });

  app.get('/api/market/quotes', async (request) => rest.getQuotes(parseIdList((request.query as { i?: string }).i)));

  app.get('/api/market/candles', async (request) => {
    const q = request.query as { instrument_id?: string; size?: string; from?: string; to?: string; include_partial?: string; oi?: string; all?: string };
    const instrumentId = parseId(q.instrument_id, 'instrument_id');
    const to = parseId(q.to, 'to');
    if (!isCandleSize(q.size)) throw new HttpError(400, 'size must be one of 1m,3m,5m,15m,30m,1h,1d');
    const partial = q.include_partial === 'true';
    const oi = q.oi === 'true';
    if (q.all === 'true' && q.size === '1d') return rest.getAllCandles(instrumentId, '1d', to, partial, oi);
    const from = parseId(q.from, 'from');
    if (to < from) throw new HttpError(400, 'to must be >= from');
    return rest.getCandleRange(instrumentId, q.size, from, to, partial, oi);
  });

  app.get('/api/market/optionchain/expiries', async (request) => {
    const underlyingId = parseId((request.query as { underlying_id?: string }).underlying_id, 'underlying_id');
    return { expiries: await rest.getExpiries(underlyingId) };
  });

  app.get('/api/market/optionchain', async (request) => {
    const q = request.query as { underlying_id?: string; expiry?: string };
    return rest.getOptionChain(parseId(q.underlying_id, 'underlying_id'), q.expiry || undefined);
  });

  app.post<{ Body: { ids?: unknown[]; mode?: unknown } }>('/api/subscriptions', async (request) => {
    const ids = Array.isArray(request.body?.ids) ? [...new Set(request.body.ids.filter(Number.isSafeInteger) as number[])].slice(0, 1000) : [];
    const mode = request.body?.mode ?? 'LTP';
    if (!ids.length) throw new HttpError(400, 'Provide at least one valid instrument id');
    if (!isStreamMode(mode)) throw new HttpError(400, 'mode must be LTP, QUOTE or DEPTH');
    await stream.startSubscriptions(ids, mode);
    return { ok: true, ids, mode, latest: ids.map(id => gateway.latestTick(id)).filter(Boolean) };
  });

  app.get('/api/order-flow/snapshot', async (request) => orderFlow.getSnapshot(parseIdList((request.query as { i?: string }).i)));
  app.get('/api/orderflow/:id/candles', async (request) => {
    const id = parseId((request.params as { id: string }).id);
    const size = (request.query as { size?: string }).size === '5m' ? '5m' : '1m';
    const tick = sqliteDb.prepare('SELECT tick_size FROM instruments WHERE id = ?').get(id) as { tick_size: number | null } | undefined;
    return { instrumentId: id, size, since: candleFlow.since(id), candles: candleFlow.candles(id, size), tickSize: tick?.tick_size ?? null,
      note: 'Built live from the Sahi stream since the app started streaming this instrument (no history). Buy/sell volume and the footprint are ESTIMATED: Sahi sends quotes, not single trades, so the volume between two quotes is placed at the last traded price and classed buy/sell against the previous best bid/ask (tick rule without depth). Book quantities are broker-visible levels, not the full exchange book.' };
  });
  app.get('/api/orderflow/:id', async (request) => {
    const [snapshot] = orderFlow.getSnapshot([parseId((request.params as { id: string }).id)]);
    if (!snapshot) throw new HttpError(404, 'No order-flow snapshot yet. Select QUOTE or DEPTH mode.');
    return snapshot;
  });
};
