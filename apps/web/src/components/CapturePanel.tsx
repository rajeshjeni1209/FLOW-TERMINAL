import { useEffect, useState } from 'react';
import type { CaptureStatus } from '@flow/shared';
import { api, isAbort } from '../lib/api';
import { inr, istTime, qty, tone } from '../lib/format';
import { useNow } from '../hooks/useNow';
import { Badge, Panel, Stat } from './ui';

const signed = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${qty(Math.abs(v))}`;

/** Live view of the server's order-flow capture (market data only). Hidden when the capture is switched off on the server. */
export function CapturePanel() {
  const [s, setS] = useState<CaptureStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const now = useNow();
  useEffect(() => {
    const controller = new AbortController();
    const load = () => api<CaptureStatus | { enabled: false }>('/api/capture/status', { signal: controller.signal })
      .then(r => { setS(r.enabled ? r : null); setError(null); }).catch(e => { if (!isAbort(e)) setError((e as Error).message); });
    void load();
    const timer = window.setInterval(load, 2000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, []);
  if (!s) return null;
  const last = Math.max(0, ...s.futures.map(f => f.lastTickAt ?? 0));
  const stale = s.phase === 'RUNNING' && (!last || now - last > 10_000);
  return <Panel title="Order-flow capture"
    badge={<><Badge kind="info" title="Trades are classified from Sahi snapshots against the best bid/ask. Not real aggressor volume.">ESTIMATED CVD</Badge>
      {s.phase === 'RUNNING' ? <Badge kind={stale || !s.ready ? 'warn' : 'up'}>{!s.ready ? 'Setting up' : stale ? 'No recent ticks' : 'Recording'}</Badge>
        : <Badge>{s.phase === 'DONE' ? 'Session saved' : 'Waiting for 09:00'}</Badge>}</>}>
    {error && <p className="down">Status not updating: {error}</p>}
    <div className="stat-grid">
      <Stat label="Spot" value={inr(s.spot)} />
      <Stat label="India VIX" value={inr(s.vix)} />
      <Stat label="Options recorded" value={s.options} />
      <Stat label="10:15 ATM strike" value={s.followedStrike == null ? '—' : qty(s.followedStrike / 100)} />
      <Stat label="Last option snapshot" value={istTime(s.lastSnapshotAt)} />
      <Stat label="Disk free" value={s.diskFreePct == null ? '—' : `${s.diskFreePct.toFixed(0)}%`} />
    </div>
    {s.futures.length > 0 && <div className="table-scroll"><table className="grid-table">
      <thead><tr><th>Future</th><th className="num">LTP</th><th className="num">Bid / ask</th><th className="num">Ticks</th><th className="num" title="Seconds of 09:15–10:15 without a tick. Over 60 makes the session invalid for Setup 1.">Missing s</th><th className="num">Last tick</th>
        <th className="num" title="09:15:00–10:14:59, against the previous tick's quote">CVD first hour est</th><th className="num" title="Same window, against the same tick's quote">same-tick quote</th>
        <th className="num">CVD day est</th></tr></thead>
      <tbody>{s.futures.map(f => <tr key={f.id}>
        <td>{f.symbol ?? `#${f.id}`} {f.primary && <Badge kind="info" title="Higher volume on the previous trading day">main</Badge>}</td>
        <td className="num">{inr(f.lastPrice)}</td><td className="num">{inr(f.bid)} / {inr(f.ask)}</td><td className="num">{qty(f.ticks)}</td><td className={`num ${f.firstHourMissingSec > 60 ? 'down' : ''}`}>{f.firstHourMissingSec}</td><td className="num">{istTime(f.lastTickAt)}</td>
        <td className={`num ${tone(f.cvdFirstHourPrevQuote)}`}>{signed(f.cvdFirstHourPrevQuote)}</td><td className={`num ${tone(f.cvdFirstHourSameQuote)}`}>{signed(f.cvdFirstHourSameQuote)}</td>
        <td className={`num ${tone(f.cvdDayPrevQuote)}`}>{signed(f.cvdDayPrevQuote)}</td>
      </tr>)}</tbody></table></div>}
    {s.alerts.length > 0 && <div>{[...s.alerts].reverse().map(a => <p key={`${a.at}${a.key}`} className="down">{istTime(a.at).slice(0, 5)} {a.message}</p>)}</div>}
    {(s.dropped > 0 || s.writerErrors.length > 0) && <p className="down">Not stored: {qty(s.dropped)} records. {s.writerErrors.at(-1)}</p>}
    <p className="fine">CVD here counts from {istTime(s.startedAt)}, when the server started today's capture; the saved files hold every tick. Paper research only, no orders.</p>
  </Panel>;
}
