import type { PracticeTradeInput } from '@flow/shared';
import { PracticeService } from '../../practice/service.js';
import { HttpError, parseId, type RouteModule } from '../http.js';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Practice (paper) trading on a replayed day. Simulated fills from recorded prices only — never sends an order. */
export const practiceRoutes: RouteModule = (app, { rest }) => {
  const practice = new PracticeService(rest);
  app.get('/api/practice/range', async () => practice.range());
  app.get('/api/practice/day', async (request) => {
    const q = request.query as { instrument_id?: string; date?: string };
    if (!q.date || !DATE.test(q.date)) throw new HttpError(400, 'date must be YYYY-MM-DD');
    return practice.day(parseId(q.instrument_id, 'instrument_id'), q.date);
  });
  app.get('/api/practice/trades', async (request) => practice.list(Math.min(1000, Number((request.query as { limit?: string }).limit ?? 200) || 200)));
  app.post<{ Body: Partial<PracticeTradeInput> }>('/api/practice/trades', async (request) => {
    const b = request.body ?? {};
    if (!b.date || !DATE.test(b.date)) throw new HttpError(400, 'date must be YYYY-MM-DD');
    if (b.type !== 'CE' && b.type !== 'PE') throw new HttpError(400, 'type must be CE or PE');
    for (const k of ['strike', 'lots', 'entryClick', 'exitClick'] as const) if (!Number.isInteger(b[k])) throw new HttpError(400, `${k} must be an integer`);
    const reason = b.reason && ['MANUAL', 'STOP', 'TARGET', 'DAY_END'].includes(b.reason) ? b.reason : 'MANUAL';
    return practice.record({ instrumentId: parseId(b.instrumentId, 'instrumentId'), date: b.date, type: b.type, strike: b.strike!, lots: b.lots!,
      entryClick: b.entryClick!, exitClick: b.exitClick!, reason, note: typeof b.note === 'string' ? b.note.slice(0, 200) : undefined });
  });
  app.delete('/api/practice/trades/:id', async (request) => { practice.remove(parseId((request.params as { id: string }).id)); return { ok: true }; });
};
