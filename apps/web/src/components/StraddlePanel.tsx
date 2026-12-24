import { useCallback, useEffect, useState } from 'react';
import type { InstrumentSummary, StraddleEvent, StraddlePosition, StraddleSettings, StraddleStatus } from '@flow/shared';
import { api, isAbort } from '../lib/api';
import { inr, instrumentLabel, istDateTime, istTime, tone } from '../lib/format';
import { Badge, Empty, Panel, Stat } from './ui';

type Props = { instrument: InstrumentSummary | null; notify: (m: string, kind?: 'error' | 'info') => void; day: string };

const rupees = (v: number | null | undefined) => v == null ? '—' : `${v < 0 ? '−' : v > 0 ? '+' : ''}₹${Math.abs(v).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
const NUMERIC: { key: 'lots' | 'stopPct' | 'slippagePct' | 'wingSteps'; label: string; step?: number }[] = [
  { key: 'lots', label: 'Lots per leg' }, { key: 'stopPct', label: 'Stop % per leg', step: 5 },
  { key: 'wingSteps', label: 'Wings ± strikes (0 = none)' }, { key: 'slippagePct', label: 'Slippage % per fill', step: 0.1 }
];
const legName = (l: { role: string; optionType: string }) => `${l.role === 'WING' ? 'wing ' : ''}${l.optionType}`;
const TIMES: { key: 'entryTime' | 'exitTime'; label: string }[] = [{ key: 'entryTime', label: 'Sell at' }, { key: 'exitTime', label: 'Time exit' }];

/**
 * Expiry-day short straddle traded by the server in PAPER mode on live Sahi data.
 * Paper fills only: no screen or endpoint here can send a real order.
 */
export function StraddlePanel({ instrument, notify, day }: Props) {
  const [status, setStatus] = useState<StraddleStatus | null>(null);
  const [positions, setPositions] = useState<StraddlePosition[]>([]);
  const [events, setEvents] = useState<StraddleEvent[]>([]);
  const [draft, setDraft] = useState<StraddleSettings | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const [s, p, e] = await Promise.all([api<StraddleStatus>('/api/straddle', { signal }), api<StraddlePosition[]>('/api/straddle/positions?limit=100', { signal }),
        api<StraddleEvent[]>(`/api/straddle/events?date=${day}`, { signal })]);
      setStatus(s); setPositions(p); setEvents(e); setDraft(d => d ?? s.settings);
    } catch (e) { if (!isAbort(e)) notify((e as Error).message); }
  }, [day, notify]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    const timer = window.setInterval(() => void load(controller.signal), 3000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [load]);

  const save = async (patch: Partial<StraddleSettings>) => {
    setSaving(true);
    try { const s = await api<StraddleStatus>('/api/straddle/settings', { method: 'PUT', body: patch }); setStatus(s); setDraft(s.settings); notify('Straddle settings saved', 'info'); }
    catch (e) { notify((e as Error).message); } finally { setSaving(false); }
  };

  if (!status || !draft) return <Panel title="Expiry straddle"><Empty>Loading…</Empty></Panel>;
  const s = status.settings, sum = status.summary;
  const canAdd = instrument && !s.underlyings.includes(instrument.id);
  const dirty = JSON.stringify(draft) !== JSON.stringify(s);

  return <div className="at-col">
    <Panel title="Expiry-day straddle" className="at-head"
      badge={<><Badge kind="info" title="Paper fills only">PAPER</Badge><Badge kind="neutral" title="This feature has no order path">Real orders: disabled</Badge>
        {status.running ? <Badge kind="up">Running</Badge> : s.enabled ? <Badge kind="warn">{status.session ? 'No instrument' : 'Market closed'}</Badge> : <Badge kind="neutral">Off</Badge>}</>}
      actions={<button className={`at-toggle ${s.enabled ? 'on' : ''}`} disabled={saving} onClick={() => void save({ enabled: !s.enabled })}>{s.enabled ? 'Stop straddle' : 'Start straddle'}</button>}>
      <p className="dim at-lead">On each instrument's <b>expiry day</b> the server sells its ATM CE + PE at {s.entryTime} on <b>paper</b>, buys back a leg that rises {s.stopPct}%, and closes the rest at {s.exitTime}.
        {s.wingSteps > 0 ? <> It also <b>buys wings</b> {s.wingSteps} strikes OTM on each side (loss capped in a gap, lower margin); a wing is sold when its side's leg stops.</> : <> <b>No wings</b> — the loss in a fast gap is not capped.</>}
        {s.variantB.enabled ? <> <b>Variant B</b> (second test, kept apart): at {s.variantB.entryTime} it also sells {s.variantB.strikeOffset ? <>a strangle {s.variantB.strikeOffset} strike{s.variantB.strikeOffset > 1 ? 's' : ''} OTM each side</> : 'the ATM straddle'} with a {s.variantB.stopPct}% leg stop, same wings and exit.</> : null}</p>
      <div className="at-instruments">
        {s.underlyings.length ? s.underlyings.map(id => {
          const u = status.underlyings.find(x => x.underlyingId === id);
          return <span key={id} className="chip on" title={u?.note}>{u?.name ?? `#${id}`}{u?.expiryToday ? ' · expiry today' : u?.nearestExpiry ? ` · next ${u.nearestExpiry}` : ''}
            <button className="link" aria-label={`Remove ${u?.name ?? id}`} onClick={() => void save({ underlyings: s.underlyings.filter(x => x !== id) })}>×</button></span>;
        }) : <span className="dim">No instrument yet.</span>}
        <button disabled={!canAdd || saving} onClick={() => instrument && void save({ underlyings: [...s.underlyings, instrument.id] })}>
          {instrument ? (canAdd ? `+ Add ${instrumentLabel(instrument)}` : `${instrumentLabel(instrument)} added`) : 'Select an instrument (Ctrl K) to add'}
        </button>
      </div>
      {status.open.map(p => <div key={p.id}>
        <h4 className="lv-sub">Open {p.variant === 'B' ? 'variant B ' : ''}straddle #{p.id} · {p.underlyingName} sold at {inr(p.indexEntry)} · {p.qty} qty ({p.lots} lot) per leg · {rupees(p.unrealised)}</h4>
        <table className="grid-table"><thead><tr><th>Leg</th><th className="num">Entry</th><th className="num">Stop</th><th className="num">LTP / exit</th><th>Status</th><th className="num">P&amp;L</th></tr></thead>
          <tbody>{p.legs.map(l => <tr key={l.id}><td>{l.role === 'WING' ? <Badge kind="neutral" title="Bought protective option">WING · BUY</Badge> : <Badge kind="info" title="Sold ATM option">SELL</Badge>} {l.optionSymbol ?? l.optionId}</td>
            <td className="num">{inr(l.entryPrice)}</td><td className="num down">{l.role === 'WING' ? '—' : inr(l.stopPrice)}</td>
            <td className="num">{l.status === 'OPEN' ? inr(l.ltp) : inr(l.exitPrice)}</td><td>{l.status === 'OPEN' ? 'open' : l.exitReason}</td>
            <td className={`num ${tone(l.unrealised)}`}>{rupees(l.unrealised)}</td></tr>)}</tbody></table>
      </div>)}
    </Panel>

    <div className="at-grid">
      <Panel title="Settings" actions={<button className="at-save" disabled={!dirty || saving} onClick={() => void save(draft)}>Save</button>}>
        <div className="at-form">
          {NUMERIC.map(f => <label key={f.key}>{f.label}<input type="number" min={0} step={f.step ?? 1} value={draft[f.key]}
            onChange={e => setDraft({ ...draft, [f.key]: Number(e.target.value) })} /></label>)}
          {TIMES.map(f => <label key={f.key}>{f.label}<input type="time" value={draft[f.key]} onChange={e => setDraft({ ...draft, [f.key]: e.target.value })} /></label>)}
        </div>
        <h4 className="lv-sub">Variant B (second paper test)</h4>
        <div className="at-form">
          <label>Variant B on<input type="checkbox" checked={draft.variantB.enabled} onChange={e => setDraft({ ...draft, variantB: { ...draft.variantB, enabled: e.target.checked } })} /></label>
          <label>B sells at<input type="time" value={draft.variantB.entryTime} onChange={e => setDraft({ ...draft, variantB: { ...draft.variantB, entryTime: e.target.value } })} /></label>
          <label>B strikes OTM (0 = straddle)<input type="number" min={0} max={10} value={draft.variantB.strikeOffset} onChange={e => setDraft({ ...draft, variantB: { ...draft.variantB, strikeOffset: Number(e.target.value) } })} /></label>
          <label>B stop % per leg<input type="number" min={5} step={5} value={draft.variantB.stopPct} onChange={e => setDraft({ ...draft, variantB: { ...draft.variantB, stopPct: Number(e.target.value) } })} /></label>
        </div>
        <h4 className="lv-sub">The rules it follows</h4>
        <ol className="at-rules">{status.rules.map(r => <li key={r}>{r}</li>)}</ol>
        <p className="fine">{status.study}</p>
      </Panel>

      <div className="at-col">
        {([['A', `Main rule results · ${s.entryTime} straddle`, sum], ['B', `Variant B results · ${s.variantB.entryTime} ${s.variantB.strikeOffset ? `strangle ±${s.variantB.strikeOffset}` : 'straddle'}`, status.summaryB]] as const).map(([v, title, x]) =>
          <Panel key={v} title={title}>
            <div className="stat-grid">
              <Stat label="Expiry days traded" value={x.trades} />
              <Stat label="Win rate" value={x.winRate == null ? '—' : `${(x.winRate * 100).toFixed(0)}%`} />
              <Stat label="Profit factor" value={x.profitFactor == null ? '—' : x.profitFactor.toFixed(2)} />
              <Stat label="Net" value={rupees(x.net)} tone={tone(x.net)} />
              <Stat label="Per trade" value={rupees(x.expectancy)} tone={tone(x.expectancy)} />
              <Stat label="Max drawdown" value={rupees(-x.maxDrawdown)} />
              <Stat label="Same days, no wings" value={rupees(x.netWithoutWings)} tone={tone(x.netWithoutWings)} />
              <Stat label="PF without wings" value={x.profitFactorWithoutWings == null ? '—' : x.profitFactorWithoutWings.toFixed(2)} />
            </div>
            {v === 'A' ? <p className="fine">"No wings" counts the same trades on their sold legs only — what they would have made without the wings.</p> : null}
          </Panel>)}
        <Panel title="Straddles" badge={<Badge>{positions.length}</Badge>}>
          {!positions.length ? <Empty>No paper straddle yet — the first one comes on the next expiry day.</Empty> : <div className="table-scroll"><table className="grid-table">
            <thead><tr><th>Date</th><th>Rule</th><th>Legs</th><th className="num">Charges</th><th className="num">Net</th></tr></thead>
            <tbody>{positions.map(p => <tr key={p.id}>
              <td>{istDateTime(p.entryAt)}</td><td>{p.variant === 'B' ? <Badge kind="neutral">B</Badge> : <Badge kind="info">Main</Badge>}</td>
              <td>{p.legs.map(l => `${legName(l)} ${inr(l.entryPrice)}→${l.exitPrice == null ? 'open' : `${inr(l.exitPrice)} ${l.exitReason}`}`).join(' · ')}</td>
              <td className="num">{rupees(p.charges)}</td><td className={`num ${tone(p.net)}`}>{p.status === 'OPEN' ? 'open' : rupees(p.net)}</td>
            </tr>)}</tbody>
          </table></div>}
        </Panel>
        <Panel title={`Straddle log · ${day}`}>
          {!events.length ? <Empty>Nothing logged on {day}.</Empty> : <ul className="sig-list at-log">{events.map(e =>
            <li key={e.id} className={`sig ${e.type === 'ENTRY' ? 'up' : e.type === 'SKIPPED' || e.type === 'DATA' || e.type === 'ERROR' || e.type === 'NOT_EXPIRY' ? 'dim' : ''}`}>
              <span className="sig-time">{istTime(e.at).slice(0, 5)}</span><span className="sig-side">{e.type}</span><span>{e.message}</span></li>)}</ul>}
        </Panel>
      </div>
    </div>
  </div>;
}
