import { useCallback, useEffect, useState } from 'react';
import type { InstrumentSummary, JournalEntry, LiveTick, PaperAccount } from '@flow/shared';
import { api } from '../lib/api';
import { inr, instrumentLabel, istDateTime, qty, signedInr, tone } from '../lib/format';
import { Badge, Empty, Panel, Spinner, Stat } from './ui';

type Props = {
  instrument: InstrumentSummary | null;
  ticks: Map<number, LiveTick>;
  onPositions: (ids: number[]) => void;
  onOpen: (id: number) => void;
  notify: (m: string, kind?: 'error' | 'info') => void;
};

export function PaperView({ instrument, ticks, onPositions, onOpen, notify }: Props) {
  const [account, setAccount] = useState<PaperAccount | null>(null);
  const [journal, setJournal] = useState<JournalEntry[]>([]);
  const [side, setSide] = useState<'BUY' | 'SELL'>('BUY');
  const lot = instrument?.lotSize && instrument.lotSize > 0 ? instrument.lotSize : 1;
  const [quantity, setQuantity] = useState(lot);
  const [busy, setBusy] = useState(false);
  const [thesis, setThesis] = useState('');
  const [action, setAction] = useState('');

  const refresh = useCallback(async () => {
    try {
      const [a, j] = await Promise.all([api<PaperAccount>('/api/paper/account'), api<JournalEntry[]>('/api/journal')]);
      setAccount(a); setJournal(j); onPositions(a.positions.map(p => p.instrumentId));
    } catch (e) { notify((e as Error).message); }
  }, [notify, onPositions]);

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => { setQuantity(lot); }, [lot, instrument?.id]);

  const tick = instrument ? ticks.get(instrument.id) : undefined;
  const live = tick && !tick.stale ? tick : undefined;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!instrument) return;
    setBusy(true);
    try {
      setAccount(await api<PaperAccount>('/api/paper/orders', { body: { instrumentId: instrument.id, side, quantity } }));
      notify(`Paper ${side} ${quantity} ${instrumentLabel(instrument)} filled at live LTP`, 'info');
      void refresh();
    } catch (err) { notify((err as Error).message); } finally { setBusy(false); }
  };

  const addJournal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!instrument) return;
    try {
      await api('/api/journal', { body: { instrumentId: instrument.id, thesis, action } });
      setThesis(''); setAction(''); void refresh();
    } catch (err) { notify((err as Error).message); }
  };

  const positions = account?.positions ?? [];
  let invested = 0; let unrealized = 0; let marked = 0;
  for (const p of positions) {
    invested += p.quantity * p.averagePricePaise;
    const t = ticks.get(p.instrumentId);
    if (t) { unrealized += p.quantity * (t.lastTradePricePaise - p.averagePricePaise); marked++; }
  }

  return <div className="paper-grid">
    <Panel title="Order ticket" badge={<Badge kind="info" title="Simulated locally. No broker order endpoint exists in this project.">PAPER ONLY</Badge>}>
      {!instrument ? <Empty>Select an instrument to paper trade.</Empty> : <form className="ticket" onSubmit={submit}>
        <div className="ticket-sym"><b>{instrumentLabel(instrument)}</b><span>{live ? `LTP ${inr(live.lastTradePricePaise)}` : 'No fresh price'}</span></div>
        <div className="side-toggle" role="radiogroup" aria-label="Side">
          {(['BUY', 'SELL'] as const).map(s => <button type="button" key={s} role="radio" aria-checked={side === s} className={`${s.toLowerCase()} ${side === s ? 'on' : ''}`} onClick={() => setSide(s)}>{s}</button>)}
        </div>
        <label>Quantity{lot > 1 && <small> · lot {lot}</small>}
          <input type="number" min={lot} step={lot} value={quantity} onChange={e => setQuantity(Number(e.target.value))} />
        </label>
        <div className="ticket-est"><span>Est. value</span><b>{live ? inr(quantity * live.lastTradePricePaise) : '—'}</b></div>
        <button type="submit" className={`primary ${side.toLowerCase()}`} disabled={busy || !live}>{busy ? <Spinner /> : `Paper ${side}`}</button>
        {!live && <p className="fine">Fills use the latest live LTP. Disabled while data is stale or before the first live tick.</p>}
      </form>}
    </Panel>

    <Panel title="Account" actions={<button className="icon-btn" onClick={() => void refresh()} title="Refresh" aria-label="Refresh account">↻</button>}>
      {!account ? <div className="center pad"><Spinner /></div> : <div className="stat-grid">
        <Stat label="Cash" value={inr(account.cashPaise)} />
        <Stat label="Invested (cost)" value={inr(invested)} />
        <Stat label="Unrealised" value={marked ? signedInr(unrealized) : '—'} tone={marked ? tone(unrealized) : undefined} />
        <Stat label="Net cash flow" value={signedInr(account.cashPaise - account.startingCashPaise)} tone={tone(account.cashPaise - account.startingCashPaise)} />
        <Stat label="Starting cash" value={inr(account.startingCashPaise)} />
        <Stat label="Real orders" value={<span className="dim">Disabled</span>} />
      </div>}
      {marked < positions.length && <p className="fine">{positions.length - marked} position(s) have no live price yet; unrealised P&amp;L excludes them.</p>}
    </Panel>

    <Panel title="Positions" className="span-2">
      {!positions.length ? <Empty>No open paper positions.</Empty> : <div className="table-scroll"><table className="grid-table">
        <thead><tr><th>Symbol</th><th>Qty</th><th>Avg</th><th>LTP</th><th>P&amp;L</th></tr></thead>
        <tbody>{positions.map(p => {
          const t = ticks.get(p.instrumentId);
          const pnl = t ? p.quantity * (t.lastTradePricePaise - p.averagePricePaise) : null;
          return <tr key={p.instrumentId}>
            <td><button className="link" onClick={() => onOpen(p.instrumentId)}>{p.symbol ?? `#${p.instrumentId}`}</button></td>
            <td className="num">{qty(p.quantity)}</td><td className="num">{inr(p.averagePricePaise)}</td>
            <td className={`num ${t?.stale ? 'stale' : ''}`}>{t ? inr(t.lastTradePricePaise) : '—'}</td>
            <td className={`num ${tone(pnl)}`}>{signedInr(pnl)}</td>
          </tr>;
        })}</tbody>
      </table></div>}
    </Panel>

    <Panel title="Orders">
      {!account?.orders.length ? <Empty>No paper orders yet.</Empty> : <div className="table-scroll short"><table className="grid-table">
        <thead><tr><th>Time</th><th>Symbol</th><th>Side</th><th>Qty</th><th>Price</th></tr></thead>
        <tbody>{account.orders.map(o => <tr key={o.id}>
          <td>{istDateTime(o.createdAt)}</td><td>{o.symbol ?? `#${o.instrumentId}`}</td>
          <td className={o.side === 'BUY' ? 'up' : 'down'}>{o.side}</td><td className="num">{qty(o.quantity)}</td><td className="num">{inr(o.pricePaise)}</td>
        </tr>)}</tbody>
      </table></div>}
    </Panel>

    <Panel title="Journal">
      {instrument && <form className="journal-form" onSubmit={addJournal}>
        <input value={thesis} onChange={e => setThesis(e.target.value)} placeholder={`Thesis for ${instrumentLabel(instrument)}`} aria-label="Thesis" required />
        <input value={action} onChange={e => setAction(e.target.value)} placeholder="Action / plan" aria-label="Action" required />
        <button type="submit">Add</button>
      </form>}
      {!journal.length ? <Empty>No journal entries.</Empty> : <ul className="journal">
        {journal.map(j => <li key={j.id}><div><b>{j.symbol ?? `#${j.instrumentId}`}</b><time>{istDateTime(j.createdAt)}</time></div><p>{j.thesis}</p><p className="dim">→ {j.action}</p></li>)}
      </ul>}
    </Panel>
  </div>;
}
