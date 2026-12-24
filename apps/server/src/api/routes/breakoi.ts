import { istDayKey, type BreakOiSettings } from '@flow/shared';
import { HttpError, type RouteModule } from '../http.js';

/** Morning-range break + OI PAPER engine. Paper ledger only — nothing here can place, modify or cancel an order. */
export const breakOiRoutes: RouteModule = (app, { breakOi }) => {
  app.get('/api/breakoi', async () => breakOi.status());

  app.put<{ Body: Partial<BreakOiSettings> }>('/api/breakoi/settings', async (request) => {
    const allowed: (keyof BreakOiSettings)[] = ['enabled', 'underlyings', 'lots', 'rangeEnd', 'baselineTime', 'band', 'minBuildUpPct', 'lastBreak', 'stopPct', 'exitTime', 'slippagePct'];
    const body = request.body ?? {};
    const unknown = Object.keys(body).filter(k => !allowed.includes(k as keyof BreakOiSettings));
    if (unknown.length) throw new HttpError(400, `Unknown setting(s): ${unknown.join(', ')}`);
    try { await breakOi.updateSettings(body); } catch (error) { throw new HttpError(400, (error as Error).message); }
    return breakOi.status();
  });

  app.get('/api/breakoi/positions', async (request) => {
    const limit = Number((request.query as { limit?: string }).limit ?? 200);
    return breakOi.positions(Number.isInteger(limit) && limit > 0 && limit <= 1000 ? limit : 200);
  });

  app.get('/api/breakoi/events', async (request) => {
    const date = (request.query as { date?: string }).date ?? istDayKey(Date.now());
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new HttpError(400, 'date must be YYYY-MM-DD');
    return breakOi.events(date);
  });
};
