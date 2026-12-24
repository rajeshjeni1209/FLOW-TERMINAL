import { useCallback, useEffect, useState } from 'react';
import type { BreakOiEvent, BreakOiPosition, BreakOiSettings, BreakOiStatus, InstrumentSummary } from '@flow/shared';
import { api, isAbort } from '../lib/api';
import { inr, instrumentLabel, istDateTime, istTime, tone } from '../lib/format';
import { Badge, Empty, Panel, Stat } from './ui';

type Props = { instrument: InstrumentSummary | null; notify: (m: string, kind?: 'error' | 'info') => void; day: string };

const rupees = (v: number | null | undefined) => v == null ? '—' : `${v < 0 ? '−' : v > 0 ? '+' : ''}₹${Math.abs(v).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
const NUMERIC: { key: 'lots' | 'band' | 'minBuildUpPct' | 'stopPct' | 'slippagePct'; label: string; step?: number }[] = [
  { key: 'lots', label: 'Lots' }, { key: 'band', label: 'OI strikes ± ATM' }, { key: 'minBuildUpPct', label: 'Min |OI build-up| %', step: 0.5 },
  { key: 'stopPct', label: 'Stop % on premium', step: 5 }, { key: 'slippagePct', label: 'Slippage % per fill', step: 0.1 }
];
const TIMES: { key: 'baselineTime' | 'rangeEnd' | 'lastBreak' | 'exitTime'; label: string }[] = [
  { key: 'baselineTime', label: 'OI from' }, { key: 'rangeEnd', label: 'Range / OI read at' }, { key: 'lastBreak', label: 'Last break' }, { key: 'exitTime', label: 'Time exit' }
];
const DAY_TEXT: Record<string, string> = {
  WATCHING: 'OI strong — watching for the break', NO_SIGNAL: 'OI weak — no trade', DISAGREED: 'break against OI — no trade',
  NO_BREAK: 'no break — no trade', LATE: 'break missed — no trade', TRADED: 'traded', SKIPPED: 'skipped (data)'
};

/**
 * Morning-range break + OI confirmation, selling the break-side ATM option — traded by the server in PAPER mode on live Sahi data.
 * Paper fills only: no screen or endpoint here can send a real order.
 */
export function BreakOiPanel({ instrument, notify, day }: Props) {
  const [status, setStatus] = useState<BreakOiStatus | null>(null);
  const [positions, setPositions] = useState<BreakOiPosition[]>([]);
  const [events, setEvents] = useState<BreakOiEvent[]>([]);
  const [draft, setDraft] = useState<BreakOiSettings | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const [s, p, e] = await Promise.all([api<BreakOiStatus>('/api/breakoi', { signal }), api<BreakOiPosition[]>('/api/breakoi/positions?limit=100', { signal }),
        api<BreakOiEvent[]>(`/api/breakoi/events?date=${day}`, { signal })]);
      setStatus(s); setPositions(p); setEvents(e); setDraft(d => d ?? s.settings);
    } catch (e) { if (!isAbort(e)) notify((e as Error).message); }
  }, [day, notify]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    const timer = window.setInterval(() => void load(controller.signal), 3000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [load]);

  const save = async (patch: Partial<BreakOiSettings>) => {
    setSaving(true);
    try { const s = await api<BreakOiStatus>('/api/breakoi/settings', { method: 'PUT', body: patch }); setStatus(s); setDraft(s.settings); notify('Break + OI settings saved', 'info'); }
    catch (e) { notify((e as Error).message); } finally { setSaving(false); }
  };

  if (!status || !draft) return <Panel title="Range break + OI"><Empty>Loading…</Empty></Panel>;
  const s = status.settings, x = status.summary;
  const canAdd = instrument && !s.underlyings.includes(instrument.id);
  const dirty = JSON.stringify(draft) !== JSON.stringify(s);

  return <div className="at-col">
    <Panel title="Range break + OI → sell the break-side option" className="at-head"
      badge={<><Badge kind="info" title="Paper fills only">PAPER</Badge><Badge kind="neutral" title="This feature has no order path">Real orders: disabled</Badge>
        {status.running ? <Badge kind="up">Running</Badge> : s.enabled ? <Badge kind="warn">{status.session ? 'No instrument' : 'Market closed'}</Badge> : <Badge kind="neutral">Off</Badge>}</>}
      actions={<button className={`at-toggle ${s.enabled ? 'on' : ''}`} disabled={saving} onClick={() => void save({ enabled: !s.enabled })}>{s.enabled ? 'Stop' : 'Start'}</button>}>
      <p className="dim at-lead">Every day at {s.rangeEnd} the server reads the morning range and the OI build-up of ATM ± {s.band} strikes since {s.baselineTime}.
        If puts or calls were added strongly (≥ {s.minBuildUpPct}%) and the <b>first</b> break of the range goes the same way, it <b>sells the ATM option on the break side</b> on paper
        (high break → PE, low break → CE), buys back if the premium rises {s.stopPct}%, else at {s.exitTime}.</p>
      <div className="at-instruments">
        {s.underlyings.length ? s.underlyings.map(id => {
          const u = status.underlyings.find(v => v.underlyingId === id);
          return <span key={id} className="chip on" title={u?.day?.note}>{u?.name ?? `#${id}`}{u?.day ? ` · ${DAY_TEXT[u.day.status] ?? u.day.status}` : ` · reads at ${s.rangeEnd}`}
            {u?.day?.buildUpPct != null ? ` (OI ${u.day.buildUpPct >= 0 ? '+' : ''}${u.day.buildUpPct.toFixed(1)}%)` : ''}
            <button className="link" aria-label={`Remove ${u?.name ?? id}`} onClick={() => void save({ underlyings: s.underlyings.filter(v => v !== id) })}>×</button></span>;
        }) : <span className="dim">No instrument yet.</span>}
        <button disabled={!canAdd || saving} onClick={() => instrument && void save({ underlyings: [...s.underlyings, instrument.id] })}>
          {instrument ? (canAdd ? `+ Add ${instrumentLabel(instrument)}` : `${instrumentLabel(instrument)} added`) : 'Select an instrument (Ctrl K) to add'}
        </button>
      </div>
      {status.open.length ? <table className="grid-table"><thead><tr><th>Open</th><th className="num">Entry</th><th className="num">Stop</th><th className="num">LTP</th><th className="num">P&amp;L</th></tr></thead>
        <tbody>{status.open.map(p => <tr key={p.id}><td><Badge kind="info">SELL</Badge> {p.optionSymbol ?? p.optionId} · {p.direction} break, OI {p.buildUpPct.toFixed(1)}% · {p.qty} qty</td>
          <td className="num">{inr(p.entryPrice)}</td><td className="num down">{inr(p.stopPrice)}</td><td className="num">{inr(p.ltp)}</td>
          <td className={`num ${tone(p.unrealised)}`}>{rupees(p.unrealised)}</td></tr>)}</tbody></table> : null}
    </Panel>

    <div className="at-grid">
      <Panel title="Settings" actions={<button className="at-save" disabled={!dirty || saving} onClick={() => void save(draft)}>Save</button>}>
        <div className="at-form">
          {NUMERIC.map(f => <label key={f.key}>{f.label}<input type="number" min={0} step={f.step ?? 1} value={draft[f.key]}
            onChange={e => setDraft({ ...draft, [f.key]: Number(e.target.value) })} /></label>)}
          {TIMES.map(f => <label key={f.key}>{f.label}<input type="time" value={draft[f.key]} onChange={e => setDraft({ ...draft, [f.key]: e.target.value })} /></label>)}
        </div>
        <h4 className="lv-sub">The rules it follows</h4>
        <ol className="at-rules">{status.rules.map(r => <li key={r}>{r}</li>)}</ol>
        <p className="fine">{status.study}</p>
      </Panel>

      <div className="at-col">
        <Panel title="Results">
          <div className="stat-grid">
            <Stat label="Trades" value={x.trades} />
            <Stat label="Win rate" value={x.winRate == null ? '—' : `${(x.winRate * 100).toFixed(0)}%`} />
            <Stat label="Profit factor" value={x.profitFactor == null ? '—' : x.profitFactor.toFixed(2)} />
            <Stat label="Net" value={rupees(x.net)} tone={tone(x.net)} />
            <Stat label="Per trade" value={rupees(x.expectancy)} tone={tone(x.expectancy)} />
            <Stat label="Max drawdown" value={rupees(-x.maxDrawdown)} />
          </div>
        </Panel>
        <Panel title="Trades" badge={<Badge>{positions.length}</Badge>}>
          {!positions.length ? <Empty>No paper trade yet — the engine trades only on days with strong OI and an agreeing break.</Empty> : <div className="table-scroll"><table className="grid-table">
            <thead><tr><th>Date</th><th>Sold</th><th>Premium</th><th className="num">Charges</th><th className="num">Net</th></tr></thead>
            <tbody>{positions.map(p => <tr key={p.id}>
              <td>{istDateTime(p.entryAt)}</td><td>{p.optionSymbol ?? p.optionId} ({p.direction}, OI {p.buildUpPct.toFixed(1)}%)</td>
              <td>{inr(p.entryPrice)}→{p.exitPrice == null ? 'open' : `${inr(p.exitPrice)} ${p.exitReason}`}</td>
              <td className="num">{rupees(p.charges)}</td><td className={`num ${tone(p.net)}`}>{p.status === 'OPEN' ? 'open' : rupees(p.net)}</td>
            </tr>)}</tbody>
          </table></div>}
        </Panel>
        <Panel title={`Break + OI log · ${day}`}>
          {!events.length ? <Empty>Nothing logged on {day}.</Empty> : <ul className="sig-list at-log">{events.map(e =>
            <li key={e.id} className={`sig ${e.type === 'ENTRY' ? 'up' : ['SKIPPED', 'DATA', 'ERROR', 'NO_SIGNAL', 'NO_BREAK', 'DISAGREED', 'LATE'].includes(e.type) ? 'dim' : ''}`}>
              <span className="sig-time">{istTime(e.at).slice(0, 5)}</span><span className="sig-side">{e.type}</span><span>{e.message}</span></li>)}</ul>}
        </Panel>
      </div>
    </div>
  </div>;
}
