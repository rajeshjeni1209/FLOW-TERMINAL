import { useCallback, useEffect, useState } from 'react';
import type { AutoPaperEvent, AutoPaperSettings, AutoPaperStatus, AutoPaperTrade, InstrumentSummary } from '@flow/shared';
import { api, isAbort } from '../lib/api';
import { inr, instrumentLabel, istDateTime, istTime, tone } from '../lib/format';
import { Badge, Empty, Panel, Stat } from './ui';
import { StraddlePanel } from './StraddlePanel';

type Props = { instrument: InstrumentSummary | null; notify: (m: string, kind?: 'error' | 'info') => void };

const rupees = (v: number | null | undefined) => v == null ? '—' : `${v < 0 ? '−' : v > 0 ? '+' : ''}₹${Math.abs(v).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
const today = () => new Date(Date.now() + 19_800_000).toISOString().slice(0, 10);
const NUMERIC: { key: keyof AutoPaperSettings; label: string; step?: number }[] = [
  { key: 'lots', label: 'Lots per trade' }, { key: 'maxTradesPerDay', label: 'Max trades / day' }, { key: 'maxDailyLoss', label: 'Daily loss limit ₹', step: 100 },
  { key: 'stopAfterLosses', label: 'Stop after losses in a row' }, { key: 'slippagePct', label: 'Slippage % per fill', step: 0.1 }
];
const TIMES: { key: 'windowStart' | 'windowEnd' | 'exitTime'; label: string }[] = [{ key: 'windowStart', label: 'Entry from' }, { key: 'windowEnd', label: 'Entry until' }, { key: 'exitTime', label: 'Time exit' }];

/**
 * Auto Trade — the user's S/R wick setup traded automatically by the server in PAPER mode on live Sahi data.
 * Paper fills only: no screen or endpoint here can send a real order.
 */
export function AutoTradeView({ instrument, notify }: Props) {
  const [status, setStatus] = useState<AutoPaperStatus | null>(null);
  const [trades, setTrades] = useState<AutoPaperTrade[]>([]);
  const [events, setEvents] = useState<AutoPaperEvent[]>([]);
  const [day, setDay] = useState(today);
  const [draft, setDraft] = useState<AutoPaperSettings | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const [s, t, e] = await Promise.all([api<AutoPaperStatus>('/api/autopaper', { signal }), api<AutoPaperTrade[]>('/api/autopaper/trades?limit=100', { signal }),
        api<AutoPaperEvent[]>(`/api/autopaper/events?date=${day}`, { signal })]);
      setStatus(s); setTrades(t); setEvents(e); setDraft(d => d ?? s.settings);
    } catch (e) { if (!isAbort(e)) notify((e as Error).message); }
  }, [day, notify]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    const timer = window.setInterval(() => void load(controller.signal), 3000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [load]);

  const save = async (patch: Partial<AutoPaperSettings>) => {
    setSaving(true);
    try { const s = await api<AutoPaperStatus>('/api/autopaper/settings', { method: 'PUT', body: patch }); setStatus(s); setDraft(s.settings); notify('Auto trade settings saved', 'info'); }
    catch (e) { notify((e as Error).message); } finally { setSaving(false); }
  };

  if (!status || !draft) return <Panel title="Auto trade"><Empty>Loading…</Empty></Panel>;
  const s = status.settings, sum = status.summary;
  const canAdd = instrument && !s.underlyings.includes(instrument.id);
  const dirty = JSON.stringify(draft) !== JSON.stringify(s);
  const override = s.dayOverride?.date === status.today.date ? s.dayOverride : null;

  return <div className="autotrade">
    <Panel title="Auto trade" className="at-head"
      badge={<><Badge kind="info" title="Paper fills only">PAPER</Badge><Badge kind="neutral" title="This feature has no order path">Real orders: disabled</Badge>
        {override && <Badge kind="warn" title="Back to the normal settings tomorrow by itself">Today only: entries till {override.windowEnd}, max {override.maxTradesPerDay}</Badge>}
        {status.running ? <Badge kind="up">Running</Badge> : s.enabled ? <Badge kind="warn">{status.session ? 'No instrument' : 'Market closed'}</Badge> : <Badge kind="neutral">Off</Badge>}</>}
      actions={<><button disabled={saving} title="Applies to today only; tomorrow the normal window returns by itself"
        onClick={() => void save({ dayOverride: override ? null : { date: status.today.date, windowEnd: '15:00', maxTradesPerDay: 5 } })}>{override ? 'Normal window today' : 'Full day today'}</button>
        <button className={`at-toggle ${s.enabled ? 'on' : ''}`} disabled={saving} onClick={() => void save({ enabled: !s.enabled })}>{s.enabled ? 'Stop engine' : 'Start engine'}</button></>}>
      <p className="dim at-lead">The server watches your instruments and trades your support / resistance setup by itself on <b>paper</b> — you do not need to click anything. Every decision is logged below.</p>
      <div className="at-instruments">
        {s.underlyings.length ? s.underlyings.map(id => {
          const u = status.underlyings.find(x => x.underlyingId === id);
          return <span key={id} className="chip on">{u?.name ?? `#${id}`}<button className="link" aria-label={`Remove ${u?.name ?? id}`} onClick={() => void save({ underlyings: s.underlyings.filter(x => x !== id) })}>×</button></span>;
        }) : <span className="dim">No instrument yet.</span>}
        <button disabled={!canAdd || saving} onClick={() => instrument && void save({ underlyings: [...s.underlyings, instrument.id] })}>
          {instrument ? (canAdd ? `+ Add ${instrumentLabel(instrument)}` : `${instrumentLabel(instrument)} added`) : 'Select an instrument (Ctrl K) to add'}
        </button>
      </div>
      <div className="stat-grid at-today">
        <Stat label="Today" value={status.today.date} />
        <Stat label="Trades today" value={`${status.today.trades} / ${s.maxTradesPerDay}`} />
        <Stat label="Net today" value={rupees(status.today.net)} tone={tone(status.today.net)} />
        <Stat label="Losses in a row" value={status.today.lossStreak} />
        <Stat label="New entries" value={status.today.blocked ? 'Blocked' : 'Allowed'} tone={status.today.blocked ? 'down' : 'up'} />
      </div>
      {status.today.blocked && <p className="banner warn">{status.today.blocked} — no new trade today.</p>}
    </Panel>

    <div className="at-grid">
      <div className="at-col">
        <Panel title="Open position">
          {!status.open.length ? <Empty>No open position.</Empty> : status.open.map(t => <div key={t.id} className="stat-grid">
            <Stat label="Contract" value={t.optionSymbol ?? t.optionId} />
            <Stat label="Qty" value={`${t.qty} (${t.lots} lot)`} />
            <Stat label="Entry" value={`${inr(t.entryPrice)} @ ${istTime(t.entryAt).slice(0, 5)}`} />
            <Stat label="LTP" value={inr(t.ltp)} />
            <Stat label="Unrealised" value={rupees(t.unrealised)} tone={tone(t.unrealised)} />
            <Stat label={`${t.underlyingName} stop`} value={inr(t.stop)} tone="down" />
            <Stat label={`${t.underlyingName} target`} value={inr(t.target)} tone="up" />
            <Stat label="Setup" value={`${t.side === 'CE' ? 'Support' : 'Resistance'} · ${t.band}`} />
          </div>)}
        </Panel>

        {status.underlyings.map(u => <Panel key={u.underlyingId} title={u.name}
          badge={u.lastPrice == null ? undefined : <Badge kind={u.stale ? 'warn' : 'info'} title={u.stale ? 'Stale: no new entry' : 'Live'}>{inr(u.lastPrice)}{u.stale ? ' · stale' : ''}</Badge>}>
          {u.note && <p className="dim">{u.note}</p>}
          {!u.bands.length ? <Empty>Levels appear once the session starts.</Empty> : <table className="lv-table">
            <tbody>{[...u.bands].sort((a, b) => b.lo - a.lo).map(b => {
              const side = u.lastPrice == null ? '' : b.lo > u.lastPrice ? 'res' : b.hi < u.lastPrice ? 'sup' : '';
              return <tr key={`${b.name}${b.lo}`} className={side}><td>{b.name}</td><td className="num">{inr(b.lo)} – {inr(b.hi)}</td>
                <td className="num dim">{u.lastPrice == null ? '' : side === 'res' ? 'resistance' : side === 'sup' ? 'support' : 'price inside'}</td></tr>;
            })}</tbody>
          </table>}
          <p className="fine">Last 5-minute candle evaluated: {u.lastEvaluated ? istTime(u.lastEvaluated).slice(0, 5) : '—'} · setups today: {u.setupsToday.length
            ? u.setupsToday.map(x => `${istTime(x.decisionAt).slice(0, 5)} ${x.side} at ${x.band.name}`).join(', ') : 'none'}</p>
        </Panel>)}

        <Panel title="Paper results (all days)" badge={<Badge kind={status.gates.open ? 'up' : 'warn'}>LIVE locked</Badge>}>
          <div className="stat-grid">
            <Stat label="Trades" value={sum.trades} />
            <Stat label="Win rate" value={sum.winRate == null ? '—' : `${(sum.winRate * 100).toFixed(0)}%`} />
            <Stat label="Profit factor" value={sum.profitFactor == null ? '—' : sum.profitFactor.toFixed(2)} />
            <Stat label="Net" value={rupees(sum.net)} tone={tone(sum.net)} />
            <Stat label="Per trade" value={rupees(sum.expectancy)} tone={tone(sum.expectancy)} />
            <Stat label="Max drawdown" value={rupees(-sum.maxDrawdown)} />
            <Stat label="Paper days" value={`${sum.paperDays} / 30`} />
          </div>
          <h4 className="lv-sub">LIVE gates (never loosened)</h4>
          <ul className="at-gates">{status.gates.checks.map(c => <li key={c.rule} className={c.ok ? 'up' : 'down'}><b>{c.ok ? '✓' : '✗'} {c.rule}</b><span className="dim">{c.detail}</span></li>)}</ul>
        </Panel>
      </div>

      <div className="at-col">
        <Panel title="Settings" actions={<button className="at-save" disabled={!dirty || saving} onClick={() => void save(draft)}>Save</button>}>
          <div className="at-form">
            {NUMERIC.map(f => <label key={f.key}>{f.label}<input type="number" min={0} step={f.step ?? 1} value={draft[f.key] as number}
              onChange={e => setDraft({ ...draft, [f.key]: Number(e.target.value) })} /></label>)}
            {TIMES.map(f => <label key={f.key}>{f.label}<input type="time" value={draft[f.key]} onChange={e => setDraft({ ...draft, [f.key]: e.target.value })} /></label>)}
          </div>
          <h4 className="lv-sub">The rules it follows</h4>
          <ol className="at-rules">{status.rules.map(r => <li key={r}>{r}</li>)}</ol>
        </Panel>

        <Panel title="Trades" badge={<Badge>{trades.length}</Badge>}>
          {!trades.length ? <Empty>No paper trade yet. Setups are rare (about 1–2 a month per index in the research).</Empty> : <div className="table-scroll"><table className="grid-table">
            <thead><tr><th>Date</th><th>Contract</th><th className="num">Entry</th><th className="num">Exit</th><th>Why</th><th className="num">Net</th></tr></thead>
            <tbody>{trades.map(t => <tr key={t.id}>
              <td>{istDateTime(t.entryAt)}</td><td>{t.optionSymbol ?? t.optionId}<small className="dim"> · {t.band}</small></td>
              <td className="num">{inr(t.entryPrice)}</td><td className="num">{t.exitPrice == null ? 'open' : inr(t.exitPrice)}</td>
              <td>{t.exitReason ?? '—'}</td><td className={`num ${tone(t.net)}`}>{rupees(t.net)}</td>
            </tr>)}</tbody>
          </table></div>}
        </Panel>

        <Panel title="Decision log" actions={<input type="date" value={day} max={today()} onChange={e => setDay(e.target.value || today())} aria-label="Log date" />}>
          {!events.length ? <Empty>Nothing logged on {day}.</Empty> : <ul className="sig-list at-log">{events.map(e =>
            <li key={e.id} className={`sig ${e.type === 'ENTRY' ? 'up' : e.type === 'EXIT' ? '' : e.type === 'SKIPPED' || e.type === 'DATA' || e.type === 'ERROR' ? 'dim' : ''}`}>
              <span className="sig-time">{istTime(e.at).slice(0, 5)}</span><span className="sig-side">{e.type}</span><span>{e.message}</span></li>)}</ul>}
        </Panel>
      </div>
    </div>
    <p className="fine">Paper only: fills are the option LTP at the decision ± slippage, with option charges. Not a profit guarantee — the research found this setup weak (PF 0.71 in 2021–24). LIVE stays locked until every gate passes.</p>

    <StraddlePanel instrument={instrument} notify={notify} day={day} />
    <p className="fine">Straddle: paper only, option selling. Not a profit guarantee — unhedged short options can lose much more than one stop in a fast move, and margin is not checked.</p>
  </div>;
}
