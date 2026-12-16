import { isCandleSize } from '@flow/shared';
import { HttpError, parseId, type RouteModule } from '../http.js';
import { LevelService } from '../../analysis/levelService.js';

/** Chart overlays computed on closed Sahi candles. Read-only. */
export const analysisRoutes: RouteModule = (app, { orderBlocks, rest }) => {
  const levels = new LevelService(rest);
  app.get('/api/analysis/levels', async (request) => {
    const q = request.query as { instrument_id?: string };
    return levels.forInstrument(parseId(q.instrument_id, 'instrument_id'));
  });
  app.get('/api/analysis/orderblocks', async (request) => {
    const q = request.query as { instrument_id?: string; size?: string };
    const id = parseId(q.instrument_id, 'instrument_id');
    if (!isCandleSize(q.size)) throw new HttpError(400, 'size must be a candle size');
    return orderBlocks.forChart(id, q.size);
  });
};
