import { useEffect, useMemo, useRef, useState } from 'react';
import type { InstrumentSummary, LiveTick, OptionChain, OptionLeg } from '@flow/shared';
import { api, isAbort } from '../lib/api';
import { compactQty, inr, instrumentLabel, istTime, pct, tone } from '../lib/format';
import { Badge, Empty, Panel, Spinner, Stat } from './ui';

const UNDERLYING_TYPES = new Set(['IDX', 'STK', 'ETF']);

function Leg({ leg, side, onPick }: { leg: OptionLeg | null; side: 'ce' | 'pe'; onPick: (id: number) => void }) {
  if (!leg) return <><td /><td /><td /><td className={`ltp ${side}`}>—</td></>;
  const dOi = leg.openInterest != null && leg.prevOpenInterest != null ? leg.openInterest - leg.prevOpenInterest : null;
  const chg = leg.prevClosePrice ? (leg.lastTradePrice - leg.prevClosePrice) / leg.prevClosePrice : null;
  const cells = [
    <td key="oi" className="num">{compactQty(leg.openInterest)}</td>,
    <td key="doi" className={`num ${tone(dOi)}`}>{dOi == null ? '—' : `${dOi > 0 ? '+' : ''}${compactQty(dOi)}`}</td>,
    <td key="iv" className="num dim">{leg.impliedVolatility == null ? '—' : leg.impliedVolatility.toFixed(1)}</td>,
    <td key="ltp" className={`ltp ${side}`}><button onClick={() => onPick(leg.instrumentId)} title={`Open #${leg.instrumentId}`}>{inr(leg.lastTradePrice)}<small className={tone(chg)}>{pct(chg, 1)}</small></button></td>
  ];
  return <>{side === 'ce' ? cells : [...cells].reverse()}</>;
}

export function OptionChainView({ underlying, underlyingTick, onPick, notify }: { underlying: InstrumentSummary; underlyingTick: LiveTick | undefined; onPick: (id: number) => void; notify: (m: string) => void }) {
  const [expiries, setExpiries] = useState<string[]>([]);
  const [expiry, setExpiry] = useState('');
  const [chain, setChain] = useState<OptionChain | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadedAt, setLoadedAt] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const atmRow = useRef<HTMLTableRowElement>(null);
  const eligible = UNDERLYING_TYPES.has(underlying.instrumentType ?? '');

  useEffect(() => {
    setExpiries([]); setExpiry(''); setChain(null); setError(null);
    if (!eligible) return;
    const controller = new AbortController();
    api<{ expiries: string[] }>(`/api/market/optionchain/expiries?underlying_id=${underlying.id}`, { signal: controller.signal })
      .then(r => { setExpiries(r.expiries); setExpiry(r.expiries[0] ?? ''); if (!r.expiries.length) setError('Sahi returned no option expiries for this instrument.'); })
      .catch(e => { if (!isAbort(e)) setError((e as Error).message); });
    return () => controller.abort();
  }, [underlying.id, eligible]);

  const load = (signal?: AbortSignal) => {
    if (!expiry) return;
    setLoading(true); setError(null);
    api<OptionChain>(`/api/market/optionchain?underlying_id=${underlying.id}&expiry=${encodeURIComponent(expiry)}`, { signal })
      .then(c => { setChain(c); setLoadedAt(Date.now()); })
      .catch(e => { if (!isAbort(e)) { setError((e as Error).message); notify((e as Error).message); } })
      .finally(() => setLoading(false));
  };
  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [expiry, underlying.id]);

  const spot = underlyingTick && !underlyingTick.stale ? underlyingTick.lastTradePricePaise : chain?.lastPrice ?? underlyingTick?.lastTradePricePaise ?? null;
  const summary = useMemo(() => {
    if (!chain?.strikes.length) return null;
    let ceOi = 0; let peOi = 0; let atm = chain.strikes[0].strike;
    for (const s of chain.strikes) {
      ceOi += s.ce?.openInterest ?? 0; peOi += s.pe?.openInterest ?? 0;
      if (spot != null && Math.abs(s.strike - spot) < Math.abs(atm - spot)) atm = s.strike;
    }
    return { ceOi, peOi, pcr: ceOi ? peOi / ceOi : null, atm: spot != null ? atm : null };
  }, [chain, spot]);

  // Centre the ATM strike inside the table's own scroller (scrollIntoView would scroll the whole page).
  useEffect(() => {
    const row = atmRow.current; const scroller = row?.closest('.chain-scroll');
    if (row && scroller) scroller.scrollTop = row.offsetTop - scroller.clientHeight / 2;
  }, [summary?.atm, chain]);

  if (!eligible) return <Panel title="Option chain"><Empty>Option chains are listed by underlying. Select an index, stock or ETF (current: {underlying.instrumentType ?? 'unknown'}).</Empty></Panel>;

  return <Panel className="chain-panel" title={`Option chain · ${instrumentLabel(underlying)}`}
    badge={loadedAt && <span className="panel-sub">REST snapshot {istTime(loadedAt)} IST</span>}
    actions={<>
      <select value={expiry} onChange={e => setExpiry(e.target.value)} disabled={!expiries.length} aria-label="Expiry">
        {expiries.map(v => <option key={v} value={v}>{v}</option>)}
      </select>
      <button className="icon-btn" onClick={() => load()} disabled={!expiry || loading} title="Refresh chain" aria-label="Refresh chain">↻</button>
    </>}>
    {summary && <div className="stat-grid chain-summary">
      <Stat label="Spot" value={inr(spot)} />
      <Stat label="ATM strike" value={inr(summary.atm)} />
      <Stat label="CE OI" value={compactQty(summary.ceOi)} />
      <Stat label="PE OI" value={compactQty(summary.peOi)} />
      <Stat label="PCR (OI)" value={summary.pcr == null ? '—' : summary.pcr.toFixed(2)} tone={summary.pcr == null ? undefined : summary.pcr > 1 ? 'up' : 'down'} />
      <Stat label="Strikes" value={chain!.strikes.length} />
    </div>}
    {error && <p className="error-text pad">{error}</p>}
    {loading && !chain ? <div className="center pad"><Spinner /></div> : chain?.strikes.length ? <div className="chain-scroll">
      <table className="chain">
        <thead>
          <tr className="side-row"><th colSpan={4} className="ce">CALLS</th><th /><th colSpan={4} className="pe">PUTS</th></tr>
          <tr><th>OI</th><th>ΔOI</th><th>IV</th><th>LTP</th><th className="strike">Strike</th><th>LTP</th><th>IV</th><th>ΔOI</th><th>OI</th></tr>
        </thead>
        <tbody>
          {chain.strikes.map(s => {
            const atm = s.strike === summary?.atm;
            const ceItm = spot != null && s.strike < spot;
            const peItm = spot != null && s.strike > spot;
            return <tr key={s.strike} ref={atm ? atmRow : undefined} className={`${atm ? 'atm' : ''} ${ceItm ? 'ce-itm' : ''} ${peItm ? 'pe-itm' : ''}`}>
              <Leg leg={s.ce} side="ce" onPick={onPick} />
              <td className="strike">{inr(s.strike)}{atm && <Badge kind="info">ATM</Badge>}</td>
              <Leg leg={s.pe} side="pe" onPick={onPick} />
            </tr>;
          })}
        </tbody>
      </table>
    </div> : !error && <Empty>No strikes loaded.</Empty>}
    <p className="fine">IV and Greeks are shown only when Sahi supplies them; nothing is estimated. Click an LTP to open that contract.</p>
  </Panel>;
}
