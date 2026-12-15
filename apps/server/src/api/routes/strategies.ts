import { StrategyRepository } from '../../strategy/repository.js';
import { validateStrategy } from '../../strategy/schema.js';
import { loadTemplates } from '../../strategy/templates.js';
import { HttpError, parseId, type RouteModule } from '../http.js';

const validated = (body: unknown) => {
  const result = validateStrategy((body as { config?: unknown } | undefined)?.config);
  if (!result.ok) throw Object.assign(new HttpError(422, 'Strategy config is invalid'), { details: result.errors });
  return result.config;
};

export const strategyRoutes: RouteModule = (app, { strategies: service }) => {
  const repo = new StrategyRepository();

  app.get('/api/strategies', async () => repo.list());
  app.get('/api/strategies/templates', async () => loadTemplates());
  app.post('/api/strategies/validate', async (request) => {
    const result = validateStrategy((request.body as { config?: unknown } | undefined)?.config);
    return result.ok ? { ok: true, config: result.config } : result;
  });

  app.get('/api/strategies/:id', async (request) => {
    const s = repo.get(parseId((request.params as { id: string }).id));
    if (!s) throw new HttpError(404, 'Strategy not found');
    return s;
  });
  app.post('/api/strategies', async (request, reply) => reply.code(201).send(repo.create(validated(request.body))));
  app.put('/api/strategies/:id', async (request) => {
    const id = parseId((request.params as { id: string }).id);
    if (!repo.get(id)) throw new HttpError(404, 'Strategy not found');
    return repo.update(id, validated(request.body));
  });
  app.delete('/api/strategies/:id', async (request) => {
    if (!repo.delete(parseId((request.params as { id: string }).id))) throw new HttpError(404, 'Strategy not found');
    return { ok: true };
  });

  // Live evaluation of a saved strategy; every result is appended to strategy_evaluations.
  app.post('/api/strategies/:id/evaluate', async (request) => {
    const s = repo.get(parseId((request.params as { id: string }).id));
    if (!s) throw new HttpError(404, 'Strategy not found');
    const result = await service.evaluateLive(s.config, s.id);
    repo.recordEvaluation(result);
    return result;
  });
  // Dry run of an unsaved config (editor preview); not logged.
  app.post('/api/strategies/evaluate', async (request) => service.evaluateLive(validated(request.body)));
  app.get('/api/strategies/:id/evaluations', async (request) => {
    const limit = Math.min(200, Number((request.query as { limit?: string }).limit ?? 50) || 50);
    return repo.evaluations(parseId((request.params as { id: string }).id), limit);
  });
};
