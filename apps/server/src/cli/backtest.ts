/*
 * Re-runnable backtest on Sahi historical candles (uses the same token cache and SQLite as the server).
 *   npm run backtest -- --strategy <id> --from 2024-09-01 [--to 2026-12-14]
 *   npm run backtest -- --file my.json --underlying 736320 --from 2025-01-01 [--no-sync] [--slippage 0.01] [--lot 20] [--fixed 1] [--charges FUTURES|NONE|...]
 * --to defaults to the last completed day. Results are saved to strategy_backtests (visible in the UI).
 */
import fs from 'node:fs';
import path from 'node:path';
import type { ChargesConfig, StrategyConfig } from '@flow/shared';
import { SahiAuthService } from '../infrastructure/SahiAuthService.js';
import { SahiRestMarketDataProvider } from '../infrastructure/SahiRestMarketDataProvider.js';
import { BacktestService, defaultSettings, settingsSchema } from '../backtest/service.js';
import { CHARGE_PRESETS } from '../backtest/charges.js';
import { lastCompletedDay } from '../backtest/history.js';
import { StrategyRepository } from '../strategy/repository.js';
import { validateStrategy } from '../strategy/schema.js';

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const opt = (name: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const fail = (m: string): never => { console.error(m); process.exit(1); };
const rupees = (v: number | null) => (v == null ? '—' : `₹${v.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`);

let config: StrategyConfig; let strategyId: number | null = null;
if (opt('strategy')) {
  strategyId = Number(opt('strategy'));
  config = new StrategyRepository().get(strategyId)?.config ?? fail(`Strategy #${strategyId} not found`);
} else if (opt('file')) {
  const raw = JSON.parse(fs.readFileSync(path.resolve(process.env.INIT_CWD ?? process.cwd(), opt('file')!), 'utf8'));
  if (opt('underlying')) raw.instrument = { ...raw.instrument, underlyingId: Number(opt('underlying')) };
  const v = validateStrategy(raw);
  config = v.ok ? v.config : fail(`Invalid strategy:\n  - ${v.errors.join('\n  - ')}`);
} else fail('Usage: npm run backtest -- (--strategy <id> | --file <json> [--underlying <id>]) --from YYYY-MM-DD [--to YYYY-MM-DD] [--no-sync] [--slippage pct] [--lot n | --fixed qty] [--charges PRESET]');

const from = opt('from') ?? fail('--from YYYY-MM-DD is required');
const base = defaultSettings(config!, from, opt('to') ?? lastCompletedDay());
const settings = settingsSchema.parse({
  ...base,
  slippagePct: opt('slippage') != null ? Number(opt('slippage')) : base.slippagePct,
  charges: opt('charges') ? CHARGE_PRESETS[opt('charges') as ChargesConfig['preset']] ?? fail(`Unknown charges preset ${opt('charges')}`) : base.charges,
  sizing: opt('fixed') ? { mode: 'FIXED', quantity: Number(opt('fixed')) } : { mode: 'RISK', lotSize: Number(opt('lot') ?? 1) }
});

const result = await new BacktestService(new SahiRestMarketDataProvider(new SahiAuthService()))
  .run({ config: config!, strategyId, settings, sync: !flag('no-sync'), log: m => console.log(m) });

const s = result.summary;
console.log(`\n${result.strategyName} — #${result.instrumentId} ${result.timeframe} ${config!.direction}  [saved as backtest #${result.id}]`);
console.log(`Data: ${result.data.candles} candles, ${result.data.sessions} sessions, ${settings.from} → ${settings.to}; slippage ${settings.slippagePct}%, charges ${settings.charges.preset}`);
console.log(`Trades ${s.trades}  win rate ${s.winRate == null ? '—' : (s.winRate * 100).toFixed(1) + '%'}  profit factor ${s.profitFactor?.toFixed(2) ?? '—'}  expectancy ${rupees(s.expectancy)}  avg R ${s.avgR?.toFixed(2) ?? '—'}`);
console.log(`Net ${rupees(s.netPnl)} (gross ${rupees(s.grossPnl)} − charges ${rupees(s.charges)})  avg win ${rupees(s.avgWin)}  avg loss ${rupees(s.avgLoss)}  max DD ${rupees(s.maxDrawdown)}  max losing streak ${s.maxConsecutiveLosses}`);
console.log('By time of day:', result.byTimeOfDay.map(b => `${b.key} ${b.trades}t ${rupees(b.netPnl)}`).join(' | '));
if (Object.keys(result.signalsBlocked).length) console.log('Blocked signals:', JSON.stringify(result.signalsBlocked));
for (const w of result.warnings) console.log(`! ${w}`);
if (opt('json')) fs.writeFileSync(path.resolve(process.env.INIT_CWD ?? process.cwd(), opt('json')!), JSON.stringify(result, null, 2));
