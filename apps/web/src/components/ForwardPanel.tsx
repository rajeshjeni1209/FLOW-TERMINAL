import { useCallback, useEffect, useState } from 'react';
import type { ForwardEvent, ForwardReport, ForwardSignal, ForwardStatus } from '@flow/shared';
import { api } from '../lib/api';
import { inr, istDateTime, istTime } from '../lib/format';
import type { SavedStrategy } from './StrategyView';
import { Badge, Empty, Panel, Spinner, Stat } from './ui';

const IST_OFFSET = 19_800_000;
const todayIst = () => new Date(Date.now() + IST_OFFSET).toISOString().slice(0, 10);
const r2 = (v: number | null | undefined) => (v == null ? '—' : `${v >= 0 ? '+' : ''}${v.toFixed(2)}`);
const tone = (v: number | null | undefined) => (v == null || v === 0 ? undefined : v > 0 ? 'up' : 'down');
const pct = (v: number | null) => (v == null ? '—' : `${(v * 100).toFixed(0)}%`);
const ms = (v: number | null) => (v == null ? '—' : v >= 1000 ? `${(v / 1000).toFixed(1)} s` : `${Math.round(v)} ms`);

function ReportView({ r }: { r: ForwardReport }) {
  return <div className="fw-report">
    <div className="stat-grid">
      <Stat label="Signals (counted)" value={`${r.signals.counted} / ${r.signals.total}`} />
      <Stat label="Overlapping" value={r.signals.overlapping} />
      <Stat label="Duplicates rejected" value={r.signals.duplicatesRejected} />
      <Stat label="Target / stop / sq-off" value={`${r.outcomes.target} / ${r.outcomes.stop} / ${r.outcomes.squareOff}`} />
      <Stat label="Win rate" value={pct(r.outcomes.winRate)} />
      <Stat label="Σ R (avg)" value={`${r2(r.outcomes.sumR)} (${r2(r.outcomes.avgR)})`} tone={tone(r.outcomes.sumR)} />
      <Stat label="Move R +5/15/30m" value={`${r2(r.avgMoveR.m5)} / ${r2(r.avgMoveR.m15)} / ${r2(r.avgMoveR.m30)}`} />
      <Stat label="Premium Δ +5/15/30m" value={[r.avgPremiumChange.m5, r.avgPremiumChange.m15, r.avgPremiumChange.m30].map(v => (v == null ? '—' : (v / 100).toFixed(2))).join(' / ')} />
    </div>
    {r.backtest && <>
      <h4>Same-day backtest</h4>
      <div className="stat-grid">
        <Stat label="Backtest trades" value={r.backtest.signals} />
        <Stat label="Matched" value={r.backtest.matched} tone={r.backtest.matched === r.backtest.signals && !r.backtest.extra.length ? 'up' : 'down'} />
        <Stat label="Missed (backtest only)" value={r.backtest.missed.join(', ') || '—'} />
        <Stat label="Extra (live only)" value={r.backtest.extra.join(', ') || '—'} />
        <Stat label="Backtest Σ R" value={r2(r.backtest.sumR)} tone={tone(r.backtest.sumR)} />
      </div>
    </>}
    <h4>Data quality</h4>
    <div className="stat-grid">
      <Stat label="Evaluations" value={r.data.evaluations} />
      <Stat label="Stale / incomplete" value={r.data.staleEvaluations} tone={r.data.staleEvaluations ? 'down' : undefined} />
      <Stat label="Missed evaluations" value={r.data.missedEvaluations} tone={r.data.missedEvaluations ? 'down' : undefined} />
      <Stat label="WS disconnects / connects" value={`${r.data.wsDisconnects} / ${r.data.wsConnects}`} />
      <Stat label="Errors" value={r.data.errors} tone={r.data.errors ? 'down' : undefined} />
      <Stat label="Eval latency avg / max" value={`${ms(r.data.latencyMs.avg)} / ${ms(r.data.latencyMs.max)}`} />
      <Stat label="Tick age avg / p95" value={`${ms(r.data.tickAgeMs.avg)} / ${ms(r.data.tickAgeMs.p95)}`} />
    </div>
    <ul className="fine fw-notes">{r.notes.map(n => <li key={n}>{n}</li>)}</ul>
  </div>;
}

export function ForwardPanel({ strategy, notify }: { strategy: SavedStrategy | null; notify: (m: string, kind?: 'error' | 'info') => void }) {
  const [status, setStatus] = useState<ForwardStatus | null>(null);
  const [date, setDate] = useState(todayIst());
  const [signals, setSignals] = useState<ForwardSignal[]>([]);
  const [events, setEvents] = useState<ForwardEvent[]>([]);
  const [report, setReport] = useState<ForwardReport | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!strategy) return;
    try {
      const [all, sig, ev] = await Promise.all([
        api<ForwardStatus[]>('/api/forward'),
        api<ForwardSignal[]>(`/api/forward/signals?date=${date}&strategyId=${strategy.id}`),
        api<ForwardEvent[]>(`/api/forward/events?date=${date}&strategyId=${strategy.id}`)
      ]);
      setStatus(all.find(s => s.strategyId === strategy.id) ?? null); setSignals(sig); setEvents(ev);
    } catch (e) { notify((e as Error).message); }
  }, [strategy, date, notify]);

  useEffect(() => { setReport(null); void load(); }, [load]);
  useEffect(() => {
    if (!status?.enabled || date !== todayIst()) return;
    const t = window.setInterval(() => void load(), 30_000);
    return () => window.clearInterval(t);
  }, [status?.enabled, date, load]);

  const toggle = async () => {
    if (!strategy) return;
    setBusy('toggle');
    try { await api(`/api/forward/${strategy.id}`, { body: { enabled: !status?.enabled } }); await load(); notify(status?.enabled ? 'Forward test stopped' : 'Forward test enabled — runs during market hours', 'info'); }
    catch (e) { notify((e as Error).message); } finally { setBusy(null); }
  };
  const loadReport = async () => {
    if (!strategy) return;
    setBusy('report');
    try { setReport(await api<ForwardReport>(`/api/forward/report?date=${date}&strategyId=${strategy.id}&compare=true`)); }
    catch (e) { notify((e as Error).message); } finally { setBusy(null); }
  };

  const enabled = !!status?.enabled;
  return <Panel title="Forward test" className="bt-panel" badge={<Badge kind="info" title="Signal-only: no orders, no money">SIGNAL-ONLY</Badge>}
    actions={strategy ? <>
      <input type="date" value={date} max={todayIst()} onChange={e => setDate(e.target.value)} aria-label="Report date" />
      <button className="icon-btn" onClick={() => void load()} title="Refresh" aria-label="Refresh">↻</button>
      <button onClick={loadReport} disabled={busy !== null}>{busy === 'report' ? <Spinner /> : 'Daily report'}</button>
      <button className={enabled ? 'ghost danger' : 'primary-ghost'} onClick={toggle} disabled={busy !== null || strategy.config.timeframe === '1d'}>
        {busy === 'toggle' ? <Spinner /> : enabled ? 'Stop forward test' : 'Start forward test'}</button>
    </> : undefined}>
    {!strategy ? <Empty>Open a saved strategy above to forward-test it on the live stream.</Empty> : <>
      <p className="bt-meta">
        {enabled ? <Badge kind={status?.running ? 'up' : 'neutral'}>{status?.running ? 'RUNNING' : 'ENABLED — waits for market hours'}</Badge> : <Badge>OFF</Badge>}
        {' '}Evaluates each closed {strategy.config.timeframe} candle on live Sahi data (instrument kept subscribed). Last evaluation {status?.lastEvaluatedAt ? `${istTime(status.lastEvaluatedAt)} IST` : '—'}
        {status?.lastFreshness ? ` · data ${status.lastFreshness}` : ''}. Outcomes update every minute from real candles.
      </p>
      {!signals.length ? <Empty>No live signals on {date}.</Empty> : <div className="table-scroll"><table className="grid-table">
        <thead><tr><th>Signal</th><th>Ref</th><th>Stop</th><th>Target</th><th>Option @ signal</th><th>R +5m</th><th>R +15m</th><th>R +30m</th><th>Premium Δ 5/15/30</th><th>Outcome</th><th>R</th><th>Latency</th></tr></thead>
        <tbody>{signals.map(s => {
          const o = s.outcome; const opt = s.snapshot.option;
          return <tr key={s.id} className={s.overlap ? 'dim' : ''}>
            <td>{istTime(s.signalTime).slice(0, 5)}{s.overlap && <> <Badge title="An earlier signal was still open — not counted as a trade">overlap</Badge></>}</td>
            <td className="num">{inr(s.snapshot.reference)}</td>
            <td className="num">{inr(s.snapshot.stopLoss)}</td><td className="num">{inr(s.snapshot.target)}</td>
            <td>{opt ? `${opt.shadow ? '(shadow) ' : ''}${opt.symbol ?? opt.instrumentId} ${inr(opt.ltp)}` : '—'}</td>
            {[0, 1, 2].map(i => <td key={i} className={`num ${tone(o?.after[i]?.moveR) ?? ''}`}>{r2(o?.after[i]?.moveR)}</td>)}
            <td className="num">{o ? o.after.map(a => (a.premiumChange == null ? '—' : (a.premiumChange / 100).toFixed(2))).join(' / ') : '—'}</td>
            <td>{o ? <Badge kind={o.exit === 'TARGET' ? 'up' : o.exit === 'STOP' ? 'down' : 'neutral'}>{o.exit.replace('_', ' ')}</Badge> : '…'}</td>
            <td className={`num ${tone(o?.resultR) ?? ''}`}>{r2(o?.resultR)}</td>
            <td className="num">{ms(s.latencyMs)}</td>
          </tr>;
        })}</tbody>
      </table></div>}
      {report && <ReportView r={report} />}
      {events.length > 0 && <>
        <h4>Events</h4>
        <ul className="fw-events">{events.slice(-40).reverse().map(e => <li key={e.id}><time>{istDateTime(e.time)}</time> <Badge kind={e.type === 'ERROR' || e.type === 'WS_DISCONNECTED' ? 'down' : e.type === 'STALE' || e.type === 'MISSED_EVALUATION' ? 'warn' : 'neutral'}>{e.type}</Badge> <span className="dim">{JSON.stringify(e.details).slice(0, 160)}</span></li>)}</ul>
      </>}
    </>}
  </Panel>;
}
