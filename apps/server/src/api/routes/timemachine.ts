import type { TimeMachineRequest } from '@flow/shared';
import { HttpError, parseId, type RouteModule } from '../http.js';
import { TimeMachineService } from '../../timemachine/service.js';

/** Time Machine: odds for an entry / stop / target from past Sahi 5-minute bars. Analysis only — no orders. */
export const timeMachineRoutes: RouteModule = (app, { rest }) => {
  const service = new TimeMachineService(rest);
  app.post('/api/timemachine', async (request) => {
    const b = (request.body ?? {}) as Record<string, unknown>;
    const num = (v: unknown, name: string) => {
      const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
      if (!Number.isFinite(n)) throw new HttpError(400, `${name} must be a number`);
      return n;
    };
    const opt = (v: unknown, name: string) => (v == null || v === '' ? undefined : num(v, name));
    const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
    const req: TimeMachineRequest = {
      instrumentId: parseId(b.instrumentId, 'instrumentId'),
      entry: Math.round(num(b.entry, 'entry')), stop: Math.round(num(b.stop, 'stop')), target: Math.round(num(b.target, 'target')),
      entryTime: str(b.entryTime), until: str(b.until),
      replays: opt(b.replays, 'replays'), seed: opt(b.seed, 'seed'), sessions: opt(b.sessions, 'sessions'), lots: opt(b.lots, 'lots')
    };
    return service.run(req);
  });
};
