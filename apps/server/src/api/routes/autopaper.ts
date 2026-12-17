import { istDayKey, type AutoPaperSettings } from '@flow/shared';
import { HttpError, type RouteModule } from '../http.js';

/** Auto PAPER engine (Stage 5 step 3). Paper ledger only — nothing here can place, modify or cancel an order. */
export const autoPaperRoutes: RouteModule = (app, { autoPaper }) => {
  app.get('/api/autopaper', async () => autoPaper.status());

  app.put<{ Body: Partial<AutoPaperSettings> }>('/api/autopaper/settings', async (request) => {
    const allowed = ['enabled', 'underlyings', 'lots', 'maxTradesPerDay', 'maxDailyLoss', 'stopAfterLosses', 'slippagePct', 'windowStart', 'windowEnd', 'exitTime', 'dayOverride'];
    const body = request.body ?? {};
    const unknown = Object.keys(body).filter(k => !allowed.includes(k));
    if (unknown.length) throw new HttpError(400, `Unknown setting(s): ${unknown.join(', ')}`);
    try { await autoPaper.updateSettings(body); } catch (error) { throw new HttpError(400, (error as Error).message); }
    return autoPaper.status();
  });

  app.get('/api/autopaper/live/:id', async (request) => {
    const id = Number((request.params as { id: string }).id);
    if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError(400, 'id must be a positive integer');
    return autoPaper.live(id);
  });

  app.get('/api/autopaper/trades', async (request) => {
    const limit = Number((request.query as { limit?: string }).limit ?? 200);
    return autoPaper.trades(Number.isInteger(limit) && limit > 0 && limit <= 1000 ? limit : 200);
  });

  app.get('/api/autopaper/events', async (request) => {
    const date = (request.query as { date?: string }).date ?? istDayKey(Date.now());
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new HttpError(400, 'date must be YYYY-MM-DD');
    return autoPaper.events(date);
  });
};
