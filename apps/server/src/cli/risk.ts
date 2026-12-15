/*
 * Risk settings and ledgers (until the Auto Trade screen exists).
 *   npm run risk -- show
 *   npm run risk -- set riskPerTradePct=1.5 maxTradesPerDay=2
 *   npm run risk -- size --entry 500 --stop 495 --target 515 [--lot 1] [--funds 5000] [--sell]
 *   npm run risk -- reset-lock --mode PAPER
 */
import { DEFAULT_RISK_SETTINGS, loadRiskSettings, saveRiskSettings } from '../trading/settings.js';
import { RiskStore, riskAmount } from '../trading/riskEngine.js';
import { sizePosition } from '../trading/sizing.js';
import { TRADING_MODES, type RiskSettings, type TradingMode } from '../trading/types.js';

const [cmd, ...rest] = process.argv.slice(2);
const opt = (n: string) => { const i = rest.indexOf(`--${n}`); return i >= 0 ? rest[i + 1] : undefined; };
const settings = loadRiskSettings();
const store = new RiskStore();

if (cmd === 'show' || !cmd) {
  console.log('Risk settings:', JSON.stringify(settings, null, 2));
  for (const mode of ['PAPER', 'APPROVAL', 'LIVE'] as TradingMode[]) console.log(`${mode} ledger:`, JSON.stringify(store.load(mode, settings)));
} else if (cmd === 'set') {
  const patch: Record<string, unknown> = {};
  for (const kv of rest) {
    const [k, v] = kv.split('=');
    if (!(k in DEFAULT_RISK_SETTINGS) || k === 'charges') { console.error(`Unknown or non-editable setting: ${k}`); process.exit(1); }
    patch[k] = v === 'true' ? true : v === 'false' ? false : Number(v);
  }
  const r = saveRiskSettings(patch as Partial<RiskSettings>);
  if (!r.ok) { console.error(`Rejected:\n  - ${r.errors.join('\n  - ')}`); process.exit(1); }
  console.log('Saved:', JSON.stringify(r.settings));
} else if (cmd === 'size') {
  const p = (n: string) => Math.round(Number(opt(n)) * 100);
  const state = store.load('PAPER', settings);
  const r = sizePosition({ direction: rest.includes('--sell') ? 'SELL' : 'BUY', entry: p('entry'), stop: p('stop'), target: p('target'),
    lotSize: Number(opt('lot') ?? 1), riskAmount: riskAmount(state, settings), availableFunds: Number(opt('funds') ?? state.equity) }, settings);
  console.log(JSON.stringify(r, null, 2));
} else if (cmd === 'reset-lock') {
  const mode = (opt('mode') ?? 'PAPER') as TradingMode;
  if (!TRADING_MODES.includes(mode)) { console.error('Unknown mode'); process.exit(1); }
  console.log(JSON.stringify(store.resetLock(mode, settings, 'cli')));
} else {
  console.error('Commands: show | set k=v … | size --entry --stop --target [--lot] [--funds] [--sell] | reset-lock --mode PAPER');
  process.exit(1);
}
