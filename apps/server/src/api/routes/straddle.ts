import { istDayKey, type StraddleSettings } from '@flow/shared';
import { HttpError, type RouteModule } from '../http.js';

/** Expiry-day straddle PAPER engine. Paper ledger only — nothing here can place, modify or cancel an order. */
export const straddleRoutes: RouteModule = (app, { straddle }) => {
  app.get('/api/straddle', async () => straddle.status());

  app.put<{ Body: Partial<StraddleSettings> }>('/api/straddle/settings', async (request) => {
    const allowed = ['enabled', 'underlyings', 'lots', 'stopPct', 'entryTime', 'exitTime', 'slippagePct', 'wingSteps', 'variantB'];
    const body = request.body ?? {};
    const unknown = Object.keys(body).filter(k => !allowed.includes(k));
    if (unknown.length) throw new HttpError(400, `Unknown setting(s): ${unknown.join(', ')}`);
    try { await straddle.updateSettings(body); } catch (error) { throw new HttpError(400, (error as Error).message); }
    return straddle.status();
  });

  app.get('/api/straddle/positions', async (request) => {
    const limit = Number((request.query as { limit?: string }).limit ?? 200);
    return straddle.positions(Number.isInteger(limit) && limit > 0 && limit <= 1000 ? limit : 200);
  });

  app.get('/api/straddle/events', async (request) => {
    const date = (request.query as { date?: string }).date ?? istDayKey(Date.now());
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new HttpError(400, 'date must be YYYY-MM-DD');
    return straddle.events(date);
  });
};
