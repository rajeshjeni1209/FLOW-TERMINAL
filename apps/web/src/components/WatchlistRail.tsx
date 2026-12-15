import { useState } from 'react';
import type { InstrumentSummary, LiveTick } from '@flow/shared';
import { inr, instrumentLabel, pct, tone } from '../lib/format';

export type Watchlist = { id: number; name: string; instruments: InstrumentSummary[] };

type Props = {
  watchlists: Watchlist[];
  activeId: number | null;
  selectedId: number | null;
  ticks: Map<number, LiveTick>;
  onActivate: (id: number) => void;
  onSelect: (i: InstrumentSummary) => void;
  onCreate: (name: string) => Promise<void>;
  onDelete: (id: number) => void;
  onAdd: () => void;
  onRemove: (watchlistId: number, instrumentId: number) => void;
};

export function WatchlistRail({ watchlists, activeId, selectedId, ticks, onActivate, onSelect, onCreate, onDelete, onAdd, onRemove }: Props) {
  const [name, setName] = useState('');
  const [creating, setCreating] = useState(false);
  const active = watchlists.find(w => w.id === activeId) ?? null;
  const canAdd = active && selectedId != null && !active.instruments.some(i => i.id === selectedId);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    await onCreate(name.trim());
    setName(''); setCreating(false);
  };

  return <aside className="rail">
    <div className="rail-head">
      <h2>Watchlists</h2>
      <button className="icon-btn" onClick={() => setCreating(c => !c)} title="New watchlist" aria-label="New watchlist">+</button>
    </div>
    {creating && <form className="rail-create" onSubmit={submit}>
      <input autoFocus value={name} maxLength={40} onChange={e => setName(e.target.value)} placeholder="Name" aria-label="Watchlist name" />
      <button type="submit">Create</button>
    </form>}
    {watchlists.length > 0 && <div className="rail-tabs" role="tablist">
      {watchlists.map(w => <button key={w.id} role="tab" aria-selected={w.id === activeId} className={w.id === activeId ? 'on' : ''} onClick={() => onActivate(w.id)}>
        {w.name}<em>{w.instruments.length}</em>
      </button>)}
    </div>}

    {!watchlists.length && !creating && <p className="rail-hint">Create a watchlist, then add instruments from search.</p>}
    {active && <>
      {active.instruments.length > 0 && <div className="rail-cols"><span>Symbol</span><span>LTP</span><span>Chg</span></div>}
      {!active.instruments.length && <p className="rail-hint">This list is empty. Select an instrument, then add it below.</p>}
      <ul className="rail-list">
        {active.instruments.map(i => {
          const t = ticks.get(i.id);
          const prev = t?.quote?.prevClosePrice;
          const change = t && prev ? (t.lastTradePricePaise - prev) / prev : null;
          return <li key={i.id} className={i.id === selectedId ? 'selected' : ''}>
            <button className="rail-row" onClick={() => onSelect(i)}>
              <span className="sym">{instrumentLabel(i)}<small>{i.exchange}{i.optionType ? ` · ${i.optionType}` : ''}</small></span>
              <span className={`num ${t?.stale ? 'stale' : ''}`}>{t ? inr(t.lastTradePricePaise) : '—'}</span>
              <span className={`num ${tone(change)}`}>{pct(change)}</span>
            </button>
            <button className="row-remove" onClick={() => onRemove(active.id, i.id)} aria-label={`Remove ${instrumentLabel(i)}`} title="Remove">×</button>
          </li>;
        })}
      </ul>
      <div className="rail-foot">
        <button disabled={!canAdd} onClick={onAdd}>{canAdd ? '+ Add selected' : selectedId == null ? 'Select an instrument to add' : 'Selected is in this list'}</button>
        <button className="ghost danger" onClick={() => { if (confirm(`Delete watchlist "${active.name}"?`)) onDelete(active.id); }}>Delete list</button>
      </div>
    </>}
  </aside>;
}
