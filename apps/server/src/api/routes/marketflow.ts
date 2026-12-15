import { istDayKey } from '@flow/shared';
import { HttpError, type RouteModule } from '../http.js';
import { SettingsError } from '../../settings/settings.js';

/** Market Flow (F&O universe ranking) and the editable analysis settings. */
export const marketFlowRoutes: RouteModule = (app, { marketFlow, settings, stream }) => {
  app.get('/api/marketflow/status', async () => marketFlow.status());
  /** Tick-stream load since the previous call (diagnostics for Sahi 4408 ping timeouts). */
  app.get('/api/stream/metrics', async () => stream.metrics());
  app.get('/api/marketflow/days', async () => marketFlow.days());
  app.get('/api/marketflow/day', async (request) => {
    const date = (request.query as { date?: string }).date ?? istDayKey(Date.now());
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new HttpError(400, 'date must be YYYY-MM-DD');
    return marketFlow.day(date);
  });
  app.get('/api/marketflow/live', async () => ({ frame: marketFlow.liveFrame(), status: marketFlow.status() }));
  app.post('/api/marketflow/backfill', async () => { void marketFlow.runBackfill(); return { started: true }; });

  app.get('/api/settings', async () => settings.get());
  app.put('/api/settings', async (request) => {
    try { return settings.update(request.body); }
    catch (error) {
      if (error instanceof SettingsError) { const e = new HttpError(422, error.message); e.details = error.details; throw e; }
      throw error;
    }
  });
  app.delete('/api/settings', async () => settings.reset());
};
