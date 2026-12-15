import { CHARGE_PRESETS } from '../../backtest/charges.js';
import { lastCompletedDay } from '../../backtest/history.js';
import { defaultSettings, settingsSchema } from '../../backtest/service.js';
import { StrategyRepository } from '../../strategy/repository.js';
import { validateStrategy } from '../../strategy/schema.js';
import { HttpError, parseId, type RouteModule } from '../http.js';

/** Strategy backtests on Sahi historical candles. Re-runnable: each run re-syncs the range unless sync=false. */
export const backtestRoutes: RouteModule = (app, { backtests }) => {
  const strategies = new StrategyRepository();

  app.get('/api/backtests/defaults', async () => ({ chargePresets: CHARGE_PRESETS, lastCompletedDay: lastCompletedDay(), slippagePct: 0.01 }));

  app.post<{ Body: { strategyId?: unknown; config?: unknown; settings?: unknown; sync?: boolean } }>('/api/backtests', async (request) => {
    const body = request.body ?? {};
    let config; let strategyId: number | null = null;
    if (body.strategyId != null) {
      strategyId = parseId(body.strategyId, 'strategyId');
      config = strategies.get(strategyId)?.config;
      if (!config) throw new HttpError(404, 'Strategy not found');
    } else {
      const v = validateStrategy(body.config);
      if (!v.ok) throw Object.assign(new HttpError(422, 'Strategy config is invalid'), { details: v.errors });
      config = v.config;
    }
    const raw = (body.settings ?? {}) as Record<string, unknown>;
    const merged = { ...defaultSettings(config, String(raw.from ?? ''), String(raw.to ?? lastCompletedDay())), ...raw };
    const parsed = settingsSchema.safeParse(merged);
    if (!parsed.success) throw Object.assign(new HttpError(422, 'Backtest settings are invalid'), { details: parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`) });
    return backtests.run({ config, strategyId, settings: parsed.data, sync: body.sync !== false, log: m => request.log.info(m) });
  });

  app.get('/api/backtests', async (request) => {
    const q = request.query as { strategyId?: string; limit?: string };
    return backtests.list(q.strategyId ? parseId(q.strategyId, 'strategyId') : undefined, Math.min(200, Number(q.limit ?? 50) || 50));
  });

  app.get('/api/backtests/:id', async (request) => {
    const run = backtests.get(parseId((request.params as { id: string }).id));
    if (!run) throw new HttpError(404, 'Backtest not found');
    return run;
  });
};
