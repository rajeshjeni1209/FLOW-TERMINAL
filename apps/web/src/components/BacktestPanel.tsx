import { useCallback, useEffect, useState } from 'react';
import type { BacktestSummary, BucketStat, ChargesConfig, StrategyBacktestResult } from '@flow/shared';
import { api } from '../lib/api';
import { inr, istDateTime, qty } from '../lib/format';
import type { SavedStrategy } from './StrategyView';
import { Badge, Empty, Panel, Spinner, Stat } from './ui';

type Defaults = { chargePresets: Record<ChargesConfig['preset'], ChargesConfig>; lastCompletedDay: string; slippagePct: number };
type RunRow = { id: number; strategyName: string; timeframe: string; settings: StrategyBacktestResult['settings']; summary: BacktestSummary; createdAt: number };

const rupee = (v: number | null | undefined) => (v == null ? '—' : `${v < 0 ? '−' : ''}₹${Math.abs(Math.round(v)).toLocaleString('en-IN')}`);
const tone = (v: number | null | undefined) => (v == null || v === 0 ? undefined : v > 0 ? 'up' : 'down');
const pctOf = (v: number | null) => (v == null ? '—' : `${(v * 100).toFixed(1)}%`);

function EquityCurve({ points }: { points: { time: number; equity: number }[] }) {
  if (points.length < 2) return null;
  const values = [0, ...points.map(p => p.equity)];
  const min = Math.min(...values); const max = Math.max(...values); const span = max - min || 1;
  const line = values.map((v, i) => `${(i / (values.length - 1)) * 100},${100 - ((v - min) / span) * 100}`).join(' ');
  const zero = 100 - ((0 - min) / span) * 100;
  return <figure className="equity">
    <svg className="spark tall" viewBox="0 0 100 100" preserveAspectRatio="none" aria-label="Equity curve (closed trades, net of charges)">
      <line x1="0" x2="100" y1={zero} y2={zero} className="spark-zero" />
      <polyline points={line} className={values.at(-1)! >= 0 ? 'up' : 'down'} />
    </svg>
    <figcaption><span>{istDateTime(points[0].time)}</span><span>Equity, net of charges · {rupee(values.at(-1)!)}</span><span>{istDateTime(points.at(-1)!.time)}</span></figcaption>
  </figure>;
}

function Buckets({ title, rows }: { title: string; rows: BucketStat[] }) {
  if (!rows.length) return null;
  const maxAbs = Math.max(...rows.map(r => Math.abs(r.netPnl)), 1);
  return <div className="buckets">
    <h4>{title}</h4>
    <table className="grid-table"><thead><tr><th>{title.split(' ').pop()}</th><th>Trades</th><th>Win</th><th>Net</th></tr></thead>
      <tbody>{rows.map(r => <tr key={r.key}>
        <td>{r.key.replace(/^\d-/, '')}</td><td className="num">{r.trades}</td><td className="num">{pctOf(r.trades ? r.wins / r.trades : null)}</td>
        <td className={`num bar-cell ${tone(r.netPnl) ?? ''}`} style={{ ['--w' as string]: `${Math.abs(r.netPnl) / maxAbs * 100}%` }}>{rupee(r.netPnl)}</td>
      </tr>)}</tbody></table>
  </div>;
}

function Result({ r }: { r: StrategyBacktestResult }) {
  const s = r.summary;
  return <div className="bt-result">
    <p className="bt-meta">
      Run #{r.id} · {r.data.candles.toLocaleString('en-IN')} candles · {r.data.sessions} sessions · {r.settings.from} → {r.settings.to} · slippage {r.settings.slippagePct}% · charges {r.settings.charges.preset} ·
      {r.settings.sizing.mode === 'RISK' ? ` risk-sized, lot ${r.settings.sizing.lotSize}` : ` fixed qty ${r.settings.sizing.quantity}`} · {r.data.source}
    </p>
    {r.warnings.length > 0 && <ul className="blocked">{r.warnings.map(w => <li key={w}>{w}</li>)}</ul>}
    <div className="stat-grid bt-stats">
      <Stat label="Net P&L" value={rupee(s.netPnl)} tone={tone(s.netPnl)} />
      <Stat label="Trades" value={s.trades} />
      <Stat label="Win rate" value={pctOf(s.winRate)} />
      <Stat label="Profit factor" value={s.profitFactor?.toFixed(2) ?? '—'} tone={s.profitFactor == null ? undefined : s.profitFactor >= 1 ? 'up' : 'down'} />
      <Stat label="Expectancy / trade" value={rupee(s.expectancy)} tone={tone(s.expectancy)} />
      <Stat label="Avg R" value={s.avgR?.toFixed(2) ?? '—'} tone={tone(s.avgR)} />
      <Stat label="Avg win" value={rupee(s.avgWin)} tone="up" />
      <Stat label="Avg loss" value={rupee(s.avgLoss)} tone="down" />
      <Stat label="Max drawdown" value={rupee(s.maxDrawdown)} tone={s.maxDrawdown < 0 ? 'down' : undefined} />
      <Stat label="Losing streak" value={s.maxConsecutiveLosses} />
      <Stat label="Gross P&L" value={rupee(s.grossPnl)} tone={tone(s.grossPnl)} />
      <Stat label="Charges" value={rupee(-s.charges)} tone="down" />
    </div>
    <EquityCurve points={r.equity} />
    <div className="bucket-grid">
      <Buckets title="By time of day" rows={r.byTimeOfDay} />
      <Buckets title="By weekday" rows={r.byWeekday} />
      <Buckets title="By month" rows={r.byMonth} />
    </div>
    {Object.keys(r.signalsBlocked).length > 0 && <p className="fine">Rule-qualified signals blocked: {Object.entries(r.signalsBlocked).map(([k, v]) => `${k} ×${v}`).join(' · ')}</p>}
    {r.trades.length > 0 && <>
      <h4>Trades ({r.trades.length}{r.trades.length > 300 ? ', latest 300 shown' : ''})</h4>
      <div className="table-scroll"><table className="grid-table">
        <thead><tr><th>Entry</th><th>Exit</th><th>Reason</th>{r.trades.some(t => t.instrumentSymbol) && <th>Contract</th>}<th>Qty</th><th>Entry ₹</th><th>Exit ₹</th><th>Gross</th><th>Charges</th><th>Net</th><th>R</th></tr></thead>
        <tbody>{[...r.trades].reverse().slice(0, 300).map(t => <tr key={t.entryTime}>
          <td>{istDateTime(t.entryTime)}</td><td>{istDateTime(t.exitTime)}</td><td><Badge kind={t.exitReason === 'TARGET' ? 'up' : t.exitReason === 'STOP' ? 'down' : 'neutral'}>{t.exitReason.replace('_', ' ')}</Badge></td>{r.trades.some(x => x.instrumentSymbol) && <td>{t.instrumentSymbol ?? "—"}</td>}
          <td className="num">{qty(t.quantity)}</td><td className="num">{inr(t.entryPrice)}</td><td className="num">{inr(t.exitPrice)}</td>
          <td className={`num ${tone(t.grossPnl) ?? ''}`}>{rupee(t.grossPnl)}</td><td className="num dim">{rupee(-t.charges)}</td>
          <td className={`num ${tone(t.netPnl) ?? ''}`}>{rupee(t.netPnl)}</td><td className="num">{t.rMultiple?.toFixed(2) ?? '—'}</td>
        </tr>)}</tbody>
      </table></div>
    </>}
    <p className="fine">Historical simulation on Sahi candles: signals on candle close, fills at the next open, stop assumed first when a candle touches both levels. Past results do not predict future results.</p>
  </div>;
}

export function BacktestPanel({ strategy, notify }: { strategy: SavedStrategy | null; notify: (m: string, kind?: 'error' | 'info') => void }) {
  const [defaults, setDefaults] = useState<Defaults | null>(null);
  const [from, setFrom] = useState('2024-09-02');
  const [to, setTo] = useState('');
  const [slippage, setSlippage] = useState(0.01);
  const [preset, setPreset] = useState<ChargesConfig['preset']>('FUTURES');
  const [sizingMode, setSizingMode] = useState<'RISK' | 'FIXED'>('RISK');
  const [lotOrQty, setLotOrQty] = useState(1);
  const [sync, setSync] = useState(true);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<StrategyBacktestResult | null>(null);
  const [runs, setRuns] = useState<RunRow[]>([]);

  useEffect(() => { api<Defaults>('/api/backtests/defaults').then(d => { setDefaults(d); setTo(d.lastCompletedDay); }).catch(e => notify((e as Error).message)); }, [notify]);
  const loadRuns = useCallback(() => {
    if (!strategy) { setRuns([]); return; }
    api<RunRow[]>(`/api/backtests?strategyId=${strategy.id}`).then(setRuns).catch(() => setRuns([]));
  }, [strategy]);
  useEffect(() => { setResult(null); loadRuns(); }, [loadRuns]);
  useEffect(() => { if (strategy) setPreset(strategy.config.instrument.trade.segment === 'EQUITY' && strategy.config.timeframe !== '1d' ? 'EQUITY_INTRADAY' : 'FUTURES'); }, [strategy]);

  const run = async () => {
    if (!strategy || !defaults) return;
    setBusy(true);
    try {
      const settings = { from, to, slippagePct: slippage, charges: defaults.chargePresets[preset], sizing: sizingMode === 'RISK' ? { mode: 'RISK', lotSize: lotOrQty } : { mode: 'FIXED', quantity: lotOrQty } };
      setResult(await api<StrategyBacktestResult>('/api/backtests', { body: { strategyId: strategy.id, settings, sync } }));
      loadRuns();
    } catch (e) { notify((e as Error).message); } finally { setBusy(false); }
  };

  return <Panel title="Backtest" className="bt-panel" badge={strategy ? <span className="panel-sub">{strategy.name} · {strategy.config.timeframe} · {strategy.config.direction}</span> : undefined}>
    {!strategy ? <Empty>Open (or save) a strategy above to backtest it on Sahi historical candles.</Empty> : <>
      <form className="bt-form" onSubmit={e => { e.preventDefault(); void run(); }}>
        <label>From<input type="date" value={from} min="2016-12-19" max={to} onChange={e => setFrom(e.target.value)} required /></label>
        <label>To<input type="date" value={to} max={defaults?.lastCompletedDay} onChange={e => setTo(e.target.value)} required /></label>
        <label>Slippage %<input type="number" step="0.005" min="0" max="2" value={slippage} onChange={e => setSlippage(Number(e.target.value))} /></label>
        <label>Charges<select value={preset} onChange={e => setPreset(e.target.value as ChargesConfig['preset'])}>
          {Object.keys(defaults?.chargePresets ?? {}).filter(p => p !== 'CUSTOM').map(p => <option key={p}>{p}</option>)}
        </select></label>
        <label>Sizing<select value={sizingMode} onChange={e => setSizingMode(e.target.value as 'RISK' | 'FIXED')}>
          <option value="RISK">Risk per trade</option><option value="FIXED">Fixed quantity</option>
        </select></label>
        <label>{sizingMode === 'RISK' ? 'Lot size' : 'Quantity'}<input type="number" min="1" step="1" value={lotOrQty} onChange={e => setLotOrQty(Math.max(1, Math.round(Number(e.target.value))))} /></label>
        <label className="check"><input type="checkbox" checked={sync} onChange={e => setSync(e.target.checked)} />Refresh data from Sahi</label>
        <button type="submit" className="primary-ghost" disabled={busy}>{busy ? <><Spinner /> Running…</> : 'Run backtest'}</button>
      </form>
      <p className="fine">Sahi history (probed 2026-12-15): intraday from ~Aug 2024, daily from Dec 2016. Today is never included. Charges are approximations (UNVERIFIED rates).</p>
      {result ? <Result r={result} /> : null}
      {runs.length > 0 && <>
        <h4>Previous runs</h4>
        <div className="table-scroll short"><table className="grid-table">
          <thead><tr><th>Run</th><th>When</th><th>Period</th><th>Trades</th><th>Win</th><th>PF</th><th>Net</th><th></th></tr></thead>
          <tbody>{runs.map(x => <tr key={x.id}>
            <td>#{x.id}</td><td>{istDateTime(x.createdAt)}</td><td>{x.settings.from} → {x.settings.to}</td><td className="num">{x.summary.trades}</td>
            <td className="num">{pctOf(x.summary.winRate)}</td><td className="num">{x.summary.profitFactor?.toFixed(2) ?? '—'}</td>
            <td className={`num ${tone(x.summary.netPnl) ?? ''}`}>{rupee(x.summary.netPnl)}</td>
            <td><button className="link" onClick={() => api<StrategyBacktestResult>(`/api/backtests/${x.id}`).then(setResult).catch(e => notify((e as Error).message))}>Open</button></td>
          </tr>)}</tbody>
        </table></div>
      </>}
    </>}
  </Panel>;
}
