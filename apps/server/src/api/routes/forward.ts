import { istDayKey } from '@flow/shared';
import { buildDailyReport } from '../../forward/daily.js';
import { ForwardRepository } from '../../forward/repository.js';
import { HttpError, parseId, type RouteModule } from '../http.js';

const dateOf = (q: { date?: string }) => {
  const date = q.date ?? istDayKey(Date.now());
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new HttpError(400, 'date must be YYYY-MM-DD');
  return date;
};

/** Stage 3 — live forward test (signal-only). Nothing here can place an order. */
export const forwardRoutes: RouteModule = (app, { forward, backtests }) => {
  const repo = new ForwardRepository();

  app.get('/api/forward', async () => forward.status());

  app.post<{ Body: { enabled?: unknown } }>('/api/forward/:strategyId', async (request) => {
    const strategyId = parseId((request.params as { strategyId: string }).strategyId, 'strategyId');
    if (typeof request.body?.enabled !== 'boolean') throw new HttpError(400, 'enabled must be true or false');
    try { await forward.setEnabled(strategyId, request.body.enabled); } catch (error) { throw new HttpError(400, (error as Error).message); }
    return forward.status().find(s => s.strategyId === strategyId);
  });

  app.get('/api/forward/signals', async (request) => {
    const q = request.query as { date?: string; strategyId?: string };
    return repo.signals(dateOf(q), q.strategyId ? parseId(q.strategyId, 'strategyId') : undefined);
  });

  app.get('/api/forward/events', async (request) => {
    const q = request.query as { date?: string; strategyId?: string };
    return repo.events(dateOf(q), q.strategyId ? parseId(q.strategyId, 'strategyId') : undefined).filter(e => e.type !== 'EVALUATED');
  });

  app.get('/api/forward/report', async (request) => {
    const q = request.query as { date?: string; strategyId?: string; compare?: string };
    return buildDailyReport(backtests, dateOf(q), parseId(q.strategyId, 'strategyId'), q.compare === 'true');
  });

  app.post('/api/forward/outcomes/refresh', async () => { await forward.updateOutcomes(); return { ok: true }; });
};
