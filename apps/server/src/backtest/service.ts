import { z } from 'zod';
import { istDayKey } from '@flow/shared';
import type { BacktestSettings, Candle, StrategyBacktestResult, StrategyConfig } from '@flow/shared';
import { sqliteDb } from '../db/database.js';
import type { SahiRestMarketDataProvider } from '../infrastructure/SahiRestMarketDataProvider.js';
import { strategyLookbackCandles } from '../strategy/engine.js';
import { lookbackMs } from '../strategy/service.js';
import { CHARGE_PRESETS } from './charges.js';
import { runBacktest, type OptionSource } from './engine.js';
import { OptionResolver, optionTypeFor, optionUniverse, toRef, underlyingSymbol, usesOptionLeg } from '../strategy/options.js';
import { istDayStart, lastCompletedDay, loadCandles, syncCandles } from './history.js';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be YYYY-MM-DD');
export const settingsSchema = z.object({
  from: date,
  to: date,
  slippagePct: z.number().min(0).max(2),
  charges: z.object({
    preset: z.enum(['FUTURES', 'OPTIONS', 'EQUITY_INTRADAY', 'CUSTOM', 'NONE']),
    brokeragePerOrder: z.number().min(0), brokerageCapPct: z.number().min(0).max(5).optional(), sttSellPct: z.number().min(0), exchangeTxnPct: z.number().min(0),
    sebiPerCrore: z.number().min(0), stampBuyPct: z.number().min(0), gstPct: z.number().min(0)
  }),
  sizing: z.discriminatedUnion('mode', [
    z.object({ mode: z.literal('RISK'), lotSize: z.number().int().min(1) }),
    z.object({ mode: z.literal('FIXED'), quantity: z.number().int().min(1) })
  ])
}).refine(s => s.from <= s.to, { message: 'from must be on or before to' });

/**
 * Defaults. OPTIONS strategies are simulated on the option premium (OPTIONS charges); others on the signal
 * instrument (futures-style charges; equity-intraday for intraday EQUITY).
 */
export function defaultSettings(config: StrategyConfig, from: string, to: string): BacktestSettings {
  const seg = config.instrument.trade.segment;
  const preset = seg === 'OPTIONS' ? 'OPTIONS' : seg === 'EQUITY' && config.timeframe !== '1d' ? 'EQUITY_INTRADAY' : 'FUTURES';
  return { from, to, slippagePct: 0.01, charges: CHARGE_PRESETS[preset], sizing: { mode: 'RISK', lotSize: 1 } };
}

export type BacktestRequest = { config: StrategyConfig; strategyId?: number | null; settings: BacktestSettings; sync?: boolean; log?: (m: string) => void };

export class BacktestService {
  constructor(private rest: SahiRestMarketDataProvider) {}

  async run({ config, strategyId = null, settings: input, sync = true, log }: BacktestRequest): Promise<StrategyBacktestResult> {
    let settings = { ...input, to: input.to > lastCompletedDay() ? lastCompletedDay() : input.to };
    const preWarnings: string[] = [];
    const fromMs = istDayStart(settings.from);
    const toMs = istDayStart(settings.to) + 86_400_000 - 1;
    const warmFrom = fromMs - lookbackMs(config, strategyLookbackCandles(config));
    const rules = [...config.entry.rules, ...config.exit.rules];
    const primaryOi = rules.some(r => r.type === 'OI_CHANGE' && !r.instrumentId);
    const auxIds = [...new Set(rules.flatMap(r => (r.type === 'OI_CHANGE' && r.instrumentId ? [r.instrumentId] : [])))];
    const id = config.instrument.underlyingId;

    if (sync) {
      log?.(`Syncing ${config.timeframe} candles for #${id} from Sahi…`);
      await syncCandles(this.rest, id, config.timeframe, warmFrom, toMs, primaryOi, (n, oldest) => log?.(`  #${id}: ${n} candles (back to ${oldest ? new Date(oldest).toISOString().slice(0, 10) : '—'})`));
      for (const auxId of auxIds) await syncCandles(this.rest, auxId, config.timeframe, warmFrom, toMs, true);
    }
    const aux = new Map<number, Candle[]>(auxIds.map(a => [a, loadCandles(a, config.timeframe, warmFrom, toMs)]));
    const candles = loadCandles(id, config.timeframe, warmFrom, toMs);
    // OPTIONS: simulate on the premium of the contract chosen at each decision (locally archived candles only).
    let option: OptionSource | undefined;
    if (usesOptionLeg(config)) {
      const symbol = await underlyingSymbol(id, this.rest);
      if (symbol) {
        const resolver = new OptionResolver(optionUniverse(symbol));
        // Only trade from when "nearest expiry" is knowable with the contracts we have locally.
        const coverage = resolver.coverageFrom(istDayKey(Date.now()));
        if (!coverage) preWarnings.push('Cannot determine which option contract was the nearest expiry historically — premium results are unreliable.');
        else if (settings.from < coverage.from) {
          preWarnings.push(`Start moved ${settings.from} → ${coverage.from}: before that, the nearest-expiry contract is not in the local scrip master`
            + `${coverage.estimated ? ' (previous expiry estimated from the spacing of listed expiries)' : ''}. Run "npm run options:archive" daily to extend premium history.`);
          settings = { ...settings, from: coverage.from > settings.to ? settings.to : coverage.from };
        }
        const t = config.instrument.trade;
        option = {
          resolve: (time, spot) => { const c = resolver.resolve(time, spot, optionTypeFor(config), t.strike ?? 'ATM', t.strikeOffset ?? 0); return c ? toRef(c) : null; },
          candlesOf: optId => loadCandles(optId, config.timeframe, warmFrom, toMs)
        };
      }
    }
    const result = runBacktest(config, candles, settings, { aux, strategyId, option, source: `Sahi ${config.timeframe} candles (cached locally${sync ? ', refreshed this run' : ''})` });
    result.warnings.unshift(...preWarnings);
    if (!result.data.candles) result.warnings.unshift(`No candles for #${id} ${config.timeframe} in ${settings.from}…${settings.to}. Sahi intraday history starts around Aug 2024; daily around Dec 2016.`);
    return this.save(config, result);
  }

  private save(config: StrategyConfig, result: StrategyBacktestResult): StrategyBacktestResult {
    const row = sqliteDb.prepare(`INSERT INTO strategy_backtests(strategy_id, instrument_id, timeframe, config_json, settings_json, summary_json, result_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(result.strategyId, result.instrumentId, result.timeframe, JSON.stringify(config), JSON.stringify(result.settings),
      JSON.stringify(result.summary), JSON.stringify(result), result.createdAt);
    const saved = { ...result, id: Number(row.lastInsertRowid) };
    sqliteDb.prepare(`UPDATE strategy_backtests SET result_json=? WHERE id=?`).run(JSON.stringify(saved), saved.id);
    return saved;
  }

  list(strategyId?: number, limit = 50) {
    const rows = (strategyId != null
      ? sqliteDb.prepare(`SELECT id, strategy_id, instrument_id, timeframe, settings_json, summary_json, config_json, created_at FROM strategy_backtests WHERE strategy_id=? ORDER BY created_at DESC LIMIT ?`).all(strategyId, limit)
      : sqliteDb.prepare(`SELECT id, strategy_id, instrument_id, timeframe, settings_json, summary_json, config_json, created_at FROM strategy_backtests ORDER BY created_at DESC LIMIT ?`).all(limit)) as
      { id: number; strategy_id: number | null; instrument_id: number; timeframe: string; settings_json: string; summary_json: string; config_json: string; created_at: number }[];
    return rows.map(r => ({ id: r.id, strategyId: r.strategy_id, instrumentId: r.instrument_id, timeframe: r.timeframe, strategyName: (JSON.parse(r.config_json) as StrategyConfig).name,
      settings: JSON.parse(r.settings_json) as BacktestSettings, summary: JSON.parse(r.summary_json), createdAt: r.created_at }));
  }

  get(id: number): StrategyBacktestResult | undefined {
    const row = sqliteDb.prepare(`SELECT result_json FROM strategy_backtests WHERE id=?`).get(id) as { result_json: string } | undefined;
    return row && JSON.parse(row.result_json) as StrategyBacktestResult;
  }
}
