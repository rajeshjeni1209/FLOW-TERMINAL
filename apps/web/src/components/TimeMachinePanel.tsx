import { useEffect, useState } from 'react';
import { isRegularSession, type TimeMachineResult } from '@flow/shared';
import { api } from '../lib/api';
import { inr, istTime } from '../lib/format';
import { Badge, Panel, Segmented, Spinner, Stat } from './ui';

const SIDES = ['Long', 'Short'] as const;
const rupees = (paise: number) => (paise / 100).toFixed(2);
const toPaise = (text: string) => Math.round(Number(text) * 100);
const nowHhmm = () => {
  if (!isRegularSession(Date.now())) return '09:20';
  const t = istTime(Date.now()).slice(0, 5);
  return t < '09:20' ? '09:20' : t > '15:10' ? '15:10' : t;
};
const signedRupees = (v: number | null) => v == null ? '—' : `${v >= 0 ? '+' : '−'}₹${Math.abs(v).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
const tone = (v: number | null) => v == null || v === 0 ? undefined : v > 0 ? 'up' : 'down';

/**
 * Time Machine: before a trade, replays the rest of the session 10,000 times from this instrument's own past Sahi
 * 5-minute bars and re-runs the same time / stop / target on every past session. Analysis only — never an order.
 */
export function TimeMachinePanel({ instrument, lastPrice }: { instrument: { id: number; symbol: string | null }; lastPrice: number | null }) {
  const [side, setSide] = useState<typeof SIDES[number]>('Long');
  const [entry, setEntry] = useState(''), [stop, setStop] = useState(''), [target, setTarget] = useState('');
  const [entryTime, setEntryTime] = useState(nowHhmm()), [until, setUntil] = useState('15:15'), [lots, setLots] = useState(1);
  const [result, setResult] = useState<TimeMachineResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Fresh plan per instrument: entry at the last price, 1 % stop, 2 % target (2R). Edit before running.
  const fill = (s: typeof SIDES[number], last: number | null) => {
    if (last == null) return;
    const k = s === 'Long' ? 1 : -1;
    setEntry(rupees(last)); setStop(rupees(last * (1 - 0.01 * k))); setTarget(rupees(last * (1 + 0.02 * k)));
  };
  useEffect(() => { setResult(null); setError(null); setEntryTime(nowHhmm()); fill(side, lastPrice); }, [instrument.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!entry) fill(side, lastPrice); }, [lastPrice]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async () => {
    setBusy(true); setError(null);
    try {
      setResult(await api<TimeMachineResult>('/api/timemachine', { method: 'POST', body: {
        instrumentId: instrument.id, entry: toPaise(entry), stop: toPaise(stop), target: toPaise(target), entryTime, until, lots
      } }));
    } catch (e) { setResult(null); setError((e as Error).message); } finally { setBusy(false); }
  };

  const r = result;
  const verdictKind = !r ? 'neutral' : /toward the target/.test(r.verdict) ? 'up' : /toward the stop/.test(r.verdict) ? 'down' : 'warn';
  return <Panel title="Time Machine" badge={<Badge kind="info" title="Simulation from past bars, not a prediction">odds</Badge>}
    actions={<button className="at-save" disabled={busy || !entry || !stop || !target} onClick={() => void run()}>{busy ? <Spinner /> : 'Run'}</button>}>
    <p className="fine tm-lead">Before a trade: replays the rest of today 10,000 times from {instrument.symbol ?? 'this instrument'}'s own last 60 sessions of 5-minute bars, and checks the same time and distances on every past day.</p>
    <div className="at-form tm-form">
      <label>Side<Segmented label="Side" options={SIDES} value={side} onChange={s => { setSide(s); fill(s, toPaise(entry) || lastPrice); }} /></label>
      <label>Entry ₹<input type="number" step="0.05" value={entry} onChange={e => setEntry(e.target.value)} /></label>
      <label>Stop ₹<input type="number" step="0.05" value={stop} onChange={e => setStop(e.target.value)} /></label>
      <label>Target ₹<input type="number" step="0.05" value={target} onChange={e => setTarget(e.target.value)} /></label>
      <label>Entry time<input type="time" value={entryTime} onChange={e => setEntryTime(e.target.value)} /></label>
      <label>Exit by<input type="time" value={until} onChange={e => setUntil(e.target.value)} /></label>
      <label>Lots<input type="number" min={1} max={100} value={lots} onChange={e => setLots(Math.max(1, Number(e.target.value) || 1))} /></label>
    </div>
    {error && <p className="error-text">{error}</p>}
    {r && <div className="tm-result">
      <p className={`tm-verdict ${verdictKind}`}><Badge kind={verdictKind as 'up' | 'down' | 'warn'}>{r.direction}</Badge> {r.verdict}</p>
      <div className="tm-bar" aria-label="Odds">
        <i className="t" style={{ width: `${r.odds.targetFirstPct}%` }} title={`Target first ${r.odds.targetFirstPct}%`} />
        <i className="s" style={{ width: `${r.odds.stopFirstPct}%` }} title={`Stop first ${r.odds.stopFirstPct}%`} />
        <i className="o" style={{ width: `${r.odds.openAtClosePct}%` }} title={`Open at ${r.until} ${r.odds.openAtClosePct}%`} />
      </div>
      <div className="stat-grid">
        <Stat label="Target first" value={`${r.odds.targetFirstPct}%`} tone="up" />
        <Stat label="Stop first" value={`${r.odds.stopFirstPct}%`} tone="down" />
        <Stat label={`Open at ${r.until}`} value={`${r.odds.openAtClosePct}%`} />
        <Stat label="Green at exit" value={`${r.odds.greenPct}%`} />
        <Stat label={`Plan R · break-even`} value={`${r.rr} R · ${r.breakEvenPct}%`} />
        <Stat label="Average R" value={r.odds.avgR.toFixed(2)} tone={tone(r.odds.avgR)} />
        <Stat label={`Avg net / trade (${r.lots} lot${r.lots > 1 ? 's' : ''})`} value={signedRupees(r.odds.avgNetRupees)} tone={tone(r.odds.avgNetRupees)} />
      </div>
      <p className="fine">Exit price range (5 · 25 · median · 75 · 95 %): {r.odds.exitPercentiles.map(p => inr(p)).join(' · ')}</p>
      <h4 className="lv-sub">What really happened on past days</h4>
      <p className="tm-history">On {r.history.days.length} past sessions ({r.pool.from} → {r.pool.to}), entering at {r.entryTime} with the same % stop and target:{' '}
        <b className="up">target {r.history.target}</b> · <b className="down">stop {r.history.stop}</b> · <b>open {r.history.open}</b>
        {' '}· avg {r.history.avgR.toFixed(2)} R{r.history.netRupees != null && <> · net <b className={tone(r.history.netRupees)}>{signedRupees(r.history.netRupees)}</b></>}</p>
      <p className="fine">Every past day at the same time, not only days when your setup appeared.</p>
      <details className="tm-days"><summary>Day by day</summary>
        <div className="table-scroll"><table className="tm-table"><thead><tr><th>Date</th><th>Entry</th><th>Result</th><th>Exit</th><th>At</th><th>R</th></tr></thead>
          <tbody>{[...r.history.days].reverse().map(d => <tr key={d.date}>
            <td>{d.date}</td><td className="num">{inr(d.entry)}</td>
            <td className={d.outcome === 'TARGET' ? 'up' : d.outcome === 'STOP' ? 'down' : 'dim'}>{d.outcome === 'OPEN' ? `open at ${r.until}` : d.outcome.toLowerCase()}</td>
            <td className="num">{inr(d.exit)}</td><td>{istTime(d.exitTime).slice(0, 5)}</td><td className={`num ${tone(d.r) ?? ''}`}>{d.r.toFixed(2)}</td></tr>)}</tbody>
        </table></div>
      </details>
      {r.warnings.length > 0 && <ul className="tm-warn">{r.warnings.map(w => <li key={w}>{w}</li>)}</ul>}
      <p className="fine">Simulation from past Sahi 5-minute bars ({r.pool.sessions} sessions, {r.pool.bars.toLocaleString('en-IN')} bars), not a prediction. Stop checked before target; gaps fill at the bar open. Charges: {r.chargesPreset === 'NONE' ? 'none (no lot)' : `${r.chargesPreset} preset (estimate)`}. {r.odds.replays.toLocaleString('en-IN')} replays, seed {r.seed}. Analysis only — it never places an order.</p>
    </div>}
  </Panel>;
}
