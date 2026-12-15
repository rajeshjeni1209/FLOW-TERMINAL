import { useCallback, useEffect, useState } from 'react';
import type { InstrumentSummary, RuleResult, StrategyConfig, StrategyEvaluation } from '@flow/shared';
import { api } from '../lib/api';
import { inr, instrumentLabel, istDateTime, istTime } from '../lib/format';
import { Badge, Empty, Panel, Spinner, Stat } from './ui';

type Stored = { id: number; name: string; config: StrategyConfig; createdAt: number; updatedAt: number };
type Template = { file: string; config: Record<string, unknown> };

/** The API answers 422 with `{ error, details }`; api() only surfaces `error`, so validation goes through /validate first. */
async function validate(config: unknown): Promise<string[]> {
  const r = await api<{ ok: boolean; errors?: string[] }>('/api/strategies/validate', { body: { config } });
  return r.ok ? [] : r.errors ?? ['Invalid config'];
}

const statusKind = (s: RuleResult['status']) => (s === 'PASS' ? 'up' : s === 'FAIL' ? 'down' : 'warn');

function RuleTable({ rules }: { rules: RuleResult[] }) {
  if (!rules.length) return <p className="fine">No rules.</p>;
  return <table className="grid-table rule-table">
    <thead><tr><th>Status</th><th>Rule</th><th>Detail</th></tr></thead>
    <tbody>{rules.map(r => <tr key={r.id}>
      <td><Badge kind={statusKind(r.status)}>{r.status === 'NO_DATA' ? 'NO DATA' : r.status}</Badge></td>
      <td><b>{r.label}</b>{r.required && <small className="req"> required</small>}{r.weight !== 1 && <small className="dim"> ×{r.weight}</small>}</td>
      <td className="reason">{r.reason}</td>
    </tr>)}</tbody>
  </table>;
}

function EvaluationView({ e }: { e: StrategyEvaluation }) {
  const kind = e.signal === 'BULLISH' ? 'up' : e.signal === 'BEARISH' ? 'down' : 'neutral';
  const fresh = e.freshness.status === 'FRESH' ? 'up' : e.freshness.status === 'STALE' ? 'warn' : 'down';
  return <div className="evaluation">
    <div className="signal-head">
      <Badge kind={kind}>{e.signal}</Badge>
      <div className="meter score-meter" aria-label={`Score ${e.score}`}>
        <i style={{ left: `${e.score}%` }} />{e.logic === 'SCORE' && <em style={{ left: `${e.minScore}%` }} title={`Min score ${e.minScore}`} />}
      </div>
      <b>{e.score}<small>/100</small></b>
    </div>
    <div className="eval-meta">
      <Badge kind={fresh} title={e.freshness.reasons.join('\n') || 'Data is fresh and complete'}>DATA {e.freshness.status}</Badge>
      <Badge kind={e.window.inWindow ? 'neutral' : 'warn'}>Window {e.window.start}–{e.window.end}</Badge>
      <span className="dim">{e.mode} · {e.timeframe} · {e.logic === 'ALL' ? 'all rules' : `score ≥ ${e.minScore}`} · evaluated {istTime(e.evaluatedAt)} IST · candle {istDateTime(e.candleTime)}</span>
    </div>
    {e.blockedBy.length > 0 && <ul className="blocked">{e.blockedBy.map(b => <li key={b}>{b}</li>)}</ul>}
    <h4>Entry rules</h4>
    <RuleTable rules={e.rules} />
    {e.exit.rules.length > 0 && <><h4>Exit rules {e.exit.triggered && <Badge kind="warn">EXIT TRIGGERED</Badge>}</h4><RuleTable rules={e.exit.rules} /></>}
    {e.levels && <div className="stat-grid levels">
      {e.option && <Stat label="Option (nearest expiry)" value={`${e.option.symbol ?? `#${e.option.instrumentId}`}`} />}
      <Stat label={e.levelsOn === "OPTION" ? "Premium (last close)" : "Reference (last close)"} value={inr(e.levels.reference)} />
      <Stat label={e.levelsOn === "OPTION" ? "Premium stop" : "Stop loss"} value={inr(e.levels.stopLoss)} tone="down" />
      <Stat label={e.levelsOn === "OPTION" ? "Premium target" : "Target"} value={inr(e.levels.target)} tone="up" />
      <Stat label="Candles" value={`${e.freshness.candlesAvailable} / ${e.freshness.candlesRequired} needed`} />
    </div>}
    <p className="invalidation"><span>Invalidation</span>{e.invalidation}</p>
    <p className="fine">Analytical signal on closed candles only — not a recommendation or a guarantee. VWAP is computed from candles (approximate).</p>
  </div>;
}

export function StrategyWorkbench({ instrument, notify, onActive }: { instrument: InstrumentSummary | null; notify: (m: string, kind?: 'error' | 'info') => void; onActive?: (s: Stored | null) => void }) {
  const [list, setList] = useState<Stored[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [text, setText] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const [evaluation, setEvaluation] = useState<StrategyEvaluation | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try { setList(await api<Stored[]>('/api/strategies')); } catch (e) { notify((e as Error).message); }
  }, [notify]);
  useEffect(() => { void refresh(); api<Template[]>('/api/strategies/templates').then(setTemplates).catch(() => undefined); }, [refresh]);

  const open = (s: Stored) => { setActiveId(s.id); setText(JSON.stringify(s.config, null, 2)); setErrors([]); setEvaluation(null); onActive?.(s); };
  const fromTemplate = (file: string) => {
    const t = templates.find(x => x.file === file);
    if (!t || !instrument) return;
    const config = { ...t.config, name: `${String(t.config.name)} · ${instrumentLabel(instrument)}`, instrument: { ...(t.config.instrument as object), underlyingId: instrument.id } };
    setActiveId(null); setText(JSON.stringify(config, null, 2)); setErrors([]); setEvaluation(null); onActive?.(null);
  };

  const parse = (): unknown | undefined => {
    try { return JSON.parse(text); } catch (e) { setErrors([`JSON syntax: ${(e as Error).message}`]); return undefined; }
  };

  const run = async (label: string, task: () => Promise<void>) => {
    setBusy(label);
    try { await task(); } catch (e) { notify((e as Error).message); } finally { setBusy(null); }
  };

  const check = () => run('validate', async () => {
    const config = parse(); if (config === undefined) return;
    const errs = await validate(config); setErrors(errs);
    if (!errs.length) notify('Config is valid', 'info');
  });

  const save = () => run('save', async () => {
    const config = parse(); if (config === undefined) return;
    const errs = await validate(config); setErrors(errs); if (errs.length) return;
    const saved = activeId
      ? await api<Stored>(`/api/strategies/${activeId}`, { method: 'PUT', body: { config } })
      : await api<Stored>('/api/strategies', { body: { config } });
    await refresh(); open(saved); notify(`Saved "${saved.name}"`, 'info');
  });

  const remove = () => activeId && confirm('Delete this strategy?') && run('delete', async () => {
    await api(`/api/strategies/${activeId}`, { method: 'DELETE' });
    setActiveId(null); setText(''); setEvaluation(null); onActive?.(null); await refresh();
  });

  const evaluate = () => run('evaluate', async () => {
    if (activeId) { setEvaluation(await api<StrategyEvaluation>(`/api/strategies/${activeId}/evaluate`, { method: 'POST' })); return; }
    const config = parse(); if (config === undefined) return;
    const errs = await validate(config); setErrors(errs); if (errs.length) return;
    setEvaluation(await api<StrategyEvaluation>('/api/strategies/evaluate', { body: { config } }));
  });

  const dirty = activeId != null && list.find(s => s.id === activeId) && JSON.stringify(list.find(s => s.id === activeId)!.config, null, 2) !== text;

  return <div className="workbench">
    <Panel title="Strategies" className="wb-list" actions={<select value="" onChange={e => fromTemplate(e.target.value)} disabled={!instrument || !templates.length} aria-label="New from template">
      <option value="">{instrument ? `+ New for ${instrumentLabel(instrument)}…` : 'Select an instrument for templates'}</option>
      {templates.map(t => <option key={t.file} value={t.file}>{String(t.config.name)}</option>)}
    </select>}>
      {!list.length ? <Empty>No saved strategies. Pick a template above to start one for the selected instrument.</Empty> : <ul className="strategy-list">
        {list.map(s => <li key={s.id}><button className={s.id === activeId ? 'on' : ''} onClick={() => open(s)}>
          <b>{s.name}</b><span>{s.config.direction} · {s.config.timeframe} · #{s.config.instrument.underlyingId} · {s.config.entry.rules.length} rules</span>
        </button></li>)}
      </ul>}
    </Panel>

    <Panel title={activeId ? `Edit strategy #${activeId}` : text ? 'New strategy (unsaved)' : 'Editor'} className="wb-editor"
      badge={dirty ? <Badge kind="warn">unsaved changes</Badge> : undefined}
      actions={text ? <>
        <button onClick={check} disabled={busy !== null}>{busy === 'validate' ? <Spinner /> : 'Validate'}</button>
        <button onClick={save} disabled={busy !== null}>{busy === 'save' ? <Spinner /> : activeId ? 'Save' : 'Save new'}</button>
        <button className="primary-ghost" onClick={evaluate} disabled={busy !== null} title={activeId && dirty ? 'Evaluates the SAVED version — save first' : 'Evaluate on live Sahi data'}>{busy === 'evaluate' ? <Spinner /> : 'Evaluate now'}</button>
        {activeId && <button className="ghost danger" onClick={remove} disabled={busy !== null}>Delete</button>}
      </> : undefined}>
      {!text ? <Empty>Open a strategy or create one from a template.</Empty> : <>
        <textarea className="json-editor" spellCheck={false} value={text} onChange={e => { setText(e.target.value); setErrors([]); }} aria-label="Strategy JSON" />
        {errors.length > 0 && <ul className="config-errors">{errors.map(e => <li key={e}>{e}</li>)}</ul>}
        <p className="fine">Prices in rupees, percentages in %. Times are IST. Rules: PRICE_VS_VWAP, EMA_RELATION, BREAKOUT, VOLUME_EXPANSION, OI_CHANGE, BID_ASK_IMBALANCE (live only).</p>
      </>}
    </Panel>

    <Panel title="Evaluation" className="wb-eval">
      {evaluation ? <EvaluationView e={evaluation} /> : <Empty>Evaluate a strategy to see the signal, score and rule-by-rule status.</Empty>}
    </Panel>
  </div>;
}
