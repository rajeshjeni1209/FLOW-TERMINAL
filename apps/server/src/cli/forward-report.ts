/*
 * Daily live forward-test report (from the forward_signals / forward_events tables).
 *   npm run forward:report -- --strategy <id> [--date YYYY-MM-DD] [--compare]
 * --compare backtests the same day on finalised Sahi candles and matches signals.
 */
import { istDayKey } from '@flow/shared';
import { SahiAuthService } from '../infrastructure/SahiAuthService.js';
import { SahiRestMarketDataProvider } from '../infrastructure/SahiRestMarketDataProvider.js';
import { BacktestService } from '../backtest/service.js';
import { buildDailyReport } from '../forward/daily.js';

const args = process.argv.slice(2);
const opt = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const strategyId = Number(opt('strategy'));
if (!Number.isSafeInteger(strategyId)) { console.error('Usage: npm run forward:report -- --strategy <id> [--date YYYY-MM-DD] [--compare]'); process.exit(1); }
const report = await buildDailyReport(new BacktestService(new SahiRestMarketDataProvider(new SahiAuthService())), opt('date') ?? istDayKey(Date.now()), strategyId, args.includes('--compare'));
console.log(JSON.stringify(report, null, 2));
