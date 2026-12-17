import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { InstrumentSummary, LevelsResponse, LiveTick, OptionChain, OptionLeg, PaperAccount, SetupLive } from '@flow/shared';
import { api, isAbort } from '../lib/api';
import { inr, instrumentLabel, istTime, signedInr, tone } from '../lib/format';
import { LIVE_SIZES, LiveChart, type ChartLine, type ChartMarker, type LiveSize } from './LiveChart';
import { Badge, Empty, Panel, Segmented } from './ui';

const UNDERLYING_TYPES = new Set(['IDX', 'STK', 'ETF']);
const SPAN = 6; // strikes each side of ATM
const store = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage unavailable */ } };
const stored = <T,>(k: string, d: T): T => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) as T : d; } catch { return d; } };

type Props = {
  instrument: InstrumentSummary | null;
  ticks: Map<number, LiveTick>;
  onStreamIds: (ids: number[]) => void;
  onPositions: (ids: number[]) => void;
  notify: (m: string, kind?: 'error' | 'info') => void;
};
type Picked = { id: number; type: 'CE' | 'PE'; strike: number; symbol: string; lotSize: number | null };

const zone = (b: { lo: number; hi: number } | null) => b ? `${inr(b.lo)} – ${inr(b.hi)}` : '—';
const away = (b: { lo: number; hi: number } | null, price: number | null) => b && price != null ? ` (${inr(Math.min(Math.abs(price - b.lo), Math.abs(price - b.hi)))} away)` : '';

/** BUY / SELL card for the S/R setup: an active signal, a pin waiting for confirmation, or the nearest buy / sell zones. */
function SignalCard({ setup, active, busy, onBuy }: { setup: SetupLive | null; active: SetupLive['setups'][number] | null; busy: boolean; onBuy: (type: 'CE' | 'PE') => void }) {
  if (!setup) return <Empty>Loading the setup…</Empty>;
  const price = setup.lastPrice;
  return <div className="pt-sig">
    {active ? <div className={`pt-sig-main ${active.side === 'CE' ? 'buy' : 'sell'}`}>
      <b>{active.side === 'CE' ? '▲ BUY CE' : '▼ BUY PE'}</b>
      <span>{active.side === 'CE' ? 'Support' : 'Resistance'} {active.band.name} held · confirmed {istTime(active.decisionAt).slice(0, 5)}</span>
      <span className="num">Stop {inr(active.stop)} · Target {active.target == null ? 'none (no band beyond 1R — skip)' : inr(active.target)} · ref {inr(active.ref)}</span>
      {!active.inWindow && <span className="dim">Outside your entry window {setup.window.start}–{setup.window.end}</span>}
      <button className={active.side === 'CE' ? 'pt-buy' : 'pt-sell'} disabled={busy || active.target == null || !setup.fresh} onClick={() => onBuy(active.side)}>
        Paper BUY ATM {active.side}</button>
    </div> : setup.pending ? <div className="pt-sig-main wait">
      <b>⏳ {setup.pending.side === 'CE' ? 'Possible BUY' : 'Possible SELL'} — waiting for confirmation</b>
      <span>Wick rejection at {setup.pending.band.name} on the {istTime(setup.pending.pinTime).slice(0, 5)} candle. The {istTime(setup.pending.decidesAt - 300_000).slice(0, 5)} candle must close {setup.pending.side === 'CE' ? 'green above it' : 'red below it'}.</span>
    </div> : <div className="pt-sig-main idle"><b>No signal now</b><span>Wait for price to come to a zone and leave a wick.</span></div>}
    <div className="pt-zones">
      <div className="up"><small>BUY zone (support)</small><b>{setup.nearestSupport?.name ?? '—'}</b><span className="num">{zone(setup.nearestSupport)}{away(setup.nearestSupport, price)}</span></div>
      <div className="down"><small>SELL zone (resistance)</small><b>{setup.nearestResistance?.name ?? '—'}</b><span className="num">{zone(setup.nearestResistance)}{away(setup.nearestResistance, price)}</span></div>
    </div>
    <p className="fine">Signals today: {setup.setups.length ? setup.setups.map(x => `${istTime(x.decisionAt).slice(0, 5)} ${x.side === 'CE' ? 'BUY' : 'SELL'}`).join(', ') : 'none'}.
      {!setup.fresh && ' Data not live — no new entry.'} Rule: price comes to a band from outside, a candle wicks into it and closes back, the next candle confirms. Tested 2021–26 on real premiums: PF 1.26 overall but 0.71 in 2021–24 — use with judgement, not a guarantee.</p>
  </div>;
}

/**
 * Paper terminal (Sahi-style): index chart, option chart, option chain ladder with buy / sell, positions with live P&L.
 * Orders are PAPER only — the server fills them at the latest fresh live LTP and never contacts a broker.
 */
export function PaperTerminal({ instrument, ticks, onStreamIds, onPositions, notify }: Props) {
  const [underlying, setUnderlying] = useState<InstrumentSummary | null>(() => stored<InstrumentSummary | null>('flow.paperUnderlying', null));
  const [expiries, setExpiries] = useState<string[]>([]);
  const [expiry, setExpiry] = useState('');
  const [chain, setChain] = useState<OptionChain | null>(null);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [lots, setLots] = useState(1);
  const [size, setSize] = useState<LiveSize>(() => stored<LiveSize>('flow.paperSize', '1m'));
  const [account, setAccount] = useState<PaperAccount | null>(null);
  const [levels, setLevels] = useState<LevelsResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [chainError, setChainError] = useState<string | null>(null);
  const [setup, setSetup] = useState<SetupLive | null>(null);
  const lotCache = useRef(new Map<number, number | null>());

  // The selected index / stock becomes the underlying (options and futures are ignored here).
  useEffect(() => {
    if (instrument && UNDERLYING_TYPES.has(instrument.instrumentType ?? '') && instrument.id !== underlying?.id) { setUnderlying(instrument); store('flow.paperUnderlying', instrument); }
  }, [instrument?.id]);
  useEffect(() => store('flow.paperSize', size), [size]);

  useEffect(() => {
    setExpiries([]); setExpiry(''); setChain(null); setPicked(null); setLevels(null); setChainError(null);
    if (!underlying) return;
    const controller = new AbortController();
    let retry: number | undefined;
    // Sahi sometimes answers 502 / 429: retry every 10 s until the expiries arrive.
    const loadExpiries = () => api<{ expiries: string[] }>(`/api/market/optionchain/expiries?underlying_id=${underlying.id}`, { signal: controller.signal })
      .then(r => { setExpiries(r.expiries); setExpiry(r.expiries[0] ?? ''); setChainError(r.expiries.length ? null : 'Sahi lists no option expiries for this instrument.'); })
      .catch(e => { if (isAbort(e)) return; setChainError(`${(e as Error).message} — retrying in 10 s`); retry = window.setTimeout(loadExpiries, 10_000); });
    void loadExpiries();
    api<LevelsResponse>(`/api/analysis/levels?instrument_id=${underlying.id}`, { signal: controller.signal }).then(setLevels).catch(() => undefined);
    return () => { controller.abort(); window.clearTimeout(retry); };
  }, [underlying?.id]);

  // Chain snapshot: strikes, IDs and OI (prices are replaced by live ticks once streaming).
  useEffect(() => {
    if (!underlying || !expiry) return;
    const controller = new AbortController();
    const load = () => api<OptionChain>(`/api/market/optionchain?underlying_id=${underlying.id}&expiry=${encodeURIComponent(expiry)}`, { signal: controller.signal })
      .then(c => { setChain(c); setChainError(null); }).catch(e => { if (!isAbort(e)) setChainError(`${(e as Error).message} — retrying`); });
    void load();
    const timer = window.setInterval(load, 30_000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [underlying?.id, expiry]);

  // The S/R setup on this underlying (bands, BUY / SELL signals, a pin waiting for confirmation), refreshed every 15 s.
  useEffect(() => {
    setSetup(null);
    if (!underlying) return;
    const controller = new AbortController();
    const load = () => api<SetupLive>(`/api/autopaper/live/${underlying.id}`, { signal: controller.signal }).then(setSetup).catch(() => undefined);
    void load();
    const timer = window.setInterval(load, 15_000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [underlying?.id]);

  const refreshAccount = useCallback(async () => {
    try { const a = await api<PaperAccount>('/api/paper/account'); setAccount(a); onPositions(a.positions.map(p => p.instrumentId)); } catch (e) { notify((e as Error).message); }
  }, [notify, onPositions]);
  useEffect(() => { void refreshAccount(); }, [refreshAccount]);

  const uTick = underlying ? ticks.get(underlying.id) : undefined;
  const spot = uTick && !uTick.stale ? uTick.lastTradePricePaise : chain?.lastPrice ?? uTick?.lastTradePricePaise ?? null;
  const rows = useMemo(() => {
    if (!chain?.strikes.length) return [];
    const sorted = [...chain.strikes].sort((a, b) => a.strike - b.strike);
    let atm = 0; if (spot != null) sorted.forEach((s, i) => { if (Math.abs(s.strike - spot) < Math.abs(sorted[atm].strike - spot)) atm = i; });
    else atm = Math.floor(sorted.length / 2);
    return sorted.slice(Math.max(0, atm - SPAN), atm + SPAN + 1).map(s => ({ ...s, atm: s.strike === sorted[atm].strike }));
  }, [chain, spot]);

  // Stream the visible strikes, the picked contract and the underlying (App merges these into its subscription).
  const streamKey = [underlying?.id, picked?.id, ...rows.flatMap(r => [r.ce?.instrumentId, r.pe?.instrumentId])].filter((x): x is number => x != null).join(',');
  useEffect(() => { onStreamIds(streamKey ? streamKey.split(',').map(Number) : []); }, [streamKey]);
  useEffect(() => () => onStreamIds([]), []);

  const live = (leg: OptionLeg | null) => {
    if (!leg) return null;
    const t = ticks.get(leg.instrumentId);
    return t && !t.stale ? { price: t.lastTradePricePaise, live: true } : { price: leg.lastTradePrice, live: false };
  };

  const pick = async (leg: OptionLeg | null, type: 'CE' | 'PE', strike: number) => {
    if (!leg) return null;
    let lot = lotCache.current.get(leg.instrumentId);
    let symbol = `${instrumentLabel(underlying!)} ${strike / 100} ${type}`;
    if (lot === undefined) {
      try { const i = await api<InstrumentSummary>(`/api/instruments/${leg.instrumentId}`); lot = i.lotSize; symbol = i.symbol ?? symbol; } catch { lot = null; }
      lotCache.current.set(leg.instrumentId, lot ?? null);
    }
    const p = { id: leg.instrumentId, type, strike, symbol, lotSize: lot ?? null };
    setPicked(p);
    return p;
  };

  const order = async (p: Picked, side: 'BUY' | 'SELL', quantity?: number) => {
    const qty = quantity ?? lots * (p.lotSize ?? 1);
    setBusy(true);
    try {
      const a = await api<PaperAccount>('/api/paper/orders', { body: { instrumentId: p.id, side, quantity: qty } });
      setAccount(a); onPositions(a.positions.map(x => x.instrumentId));
      notify(`PAPER ${side} ${qty} × ${p.symbol} filled`, 'info');
    } catch (e) { notify((e as Error).message); } finally { setBusy(false); }
  };

  const position = picked ? account?.positions.find(x => x.instrumentId === picked.id) : undefined;
  const pickedTick = picked ? ticks.get(picked.id) : undefined;
  const pickedLtp = pickedTick && !pickedTick.stale ? pickedTick.lastTradePricePaise : null;

  // The latest signal counts as "active" for 30 minutes after its confirmation candle closed.
  const latest = setup?.setups.at(-1) ?? null;
  const active = latest && Date.now() - latest.decisionAt < 30 * 60_000 ? latest : null;
  const indexLines: ChartLine[] = useMemo(() => {
    const out: ChartLine[] = (levels?.levels ?? []).filter(l => l.kind === 'ZONE' || ['PDH', 'PDL', 'ORH', 'ORL'].includes(l.kind))
      .map(l => ({ price: l.price, title: l.kind === 'ZONE' ? `${spot != null && l.price > spot ? 'R' : 'S'} ×${l.zone?.touches ?? ''}` : l.kind, tone: spot != null && l.price > spot ? 'down' : 'up', dashed: l.kind !== 'ZONE' }));
    if (active) out.push({ price: active.stop, title: 'STOP', tone: 'down', dashed: true }, ...(active.target != null ? [{ price: active.target, title: 'TARGET', tone: 'up' as const, dashed: true }] : []));
    return out;
  }, [levels, spot != null && Math.round(spot / 1000), active?.decisionAt]);
  const markers: ChartMarker[] = useMemo(() => (setup?.setups ?? []).map(x => ({ time: x.confirmTime, side: x.side === 'CE' ? 'BUY' as const : 'SELL' as const,
    text: `${x.side === 'CE' ? 'BUY CE' : 'BUY PE'} @ ${x.band.name}`, dim: !x.inWindow || x.target == null })), [setup]);

  const buyAtm = async (type: 'CE' | 'PE') => {
    const row = rows.find(r => r.atm); const leg = row ? (type === 'CE' ? row.ce : row.pe) : null;
    if (!row || !leg) { notify('ATM contract not in the chain yet'); return; }
    const p = await pick(leg, type, row.strike);
    if (p) await order(p, 'BUY');
  };
  const optionLines: ChartLine[] = useMemo(() => position ? [{ price: position.averagePricePaise, title: `Avg ${position.quantity}`, tone: 'accent' }] : [], [position?.averagePricePaise, position?.quantity]);

  const positions = (account?.positions ?? []).map(p => {
    const t = ticks.get(p.instrumentId); const ltp = t && !t.stale ? t.lastTradePricePaise : null;
    return { ...p, ltp, pnl: ltp == null ? null : (ltp - p.averagePricePaise) * p.quantity };
  });
  const totalPnl = positions.reduce((s, p) => s + (p.pnl ?? 0), 0);

  if (!underlying) return <Panel title="Paper trading"><Empty>Search an index or stock (<kbd>Ctrl K</kbd>), e.g. SENSEX or NIFTY 50, to open its option chain here.</Empty></Panel>;

  return <div className="pt">
    <div className="pt-bar">
      <b>{instrumentLabel(underlying)}</b>
      <span className={`num ${uTick && !uTick.stale ? '' : 'dim'}`}>{inr(spot)}</span>
      {uTick?.stale !== false && <Badge kind="warn" title="No fresh tick: paper fills are disabled">stale</Badge>}
      <select value={expiry} onChange={e => setExpiry(e.target.value)} disabled={!expiries.length} aria-label="Expiry">{expiries.map(v => <option key={v} value={v}>{v}</option>)}</select>
      <Segmented label="Candle size" options={LIVE_SIZES} value={size} onChange={setSize} />
      <Badge kind="info" title="Simulated orders only">PAPER</Badge>
      <span className="dim">Fills at the live LTP · no broker order</span>
    </div>

    <div className="pt-grid">
      <Panel title={`${instrumentLabel(underlying)} · ${size}`} className="pt-index">
        <LiveChart instrumentId={underlying.id} size={size} tick={uTick} lines={indexLines} markers={markers} empty="" />
      </Panel>
      <Panel title={picked ? `${picked.symbol} · ${size}` : 'Option chart'} className="pt-option"
        badge={picked ? <span className={`num ${pickedLtp == null ? 'dim' : ''}`}>{inr(pickedLtp)}</span> : undefined}>
        <LiveChart instrumentId={picked?.id ?? null} size={size} tick={pickedTick} lines={optionLines} empty="Click a CE / PE price in the chain to open its chart." />
      </Panel>

      <Panel title="S/R signal" className="pt-signal"
        badge={<Badge kind="neutral" title="Wick rejection at a support / resistance band + confirmation candle, closed 5-minute candles">5m · closed candles</Badge>}>
        <SignalCard setup={setup} active={active} busy={busy} onBuy={type => void buyAtm(type)} />
      </Panel>

      <Panel title="Option chain" className="pt-chain" badge={chain ? <span className="panel-sub">ATM ±{SPAN}</span> : undefined}>
        {!rows.length ? <Empty>{chainError ?? (expiry ? 'Loading chain…' : 'Loading expiries…')}</Empty> : <table className="pt-ladder">
          <thead><tr><th colSpan={2}>CALL</th><th>Strike</th><th colSpan={2}>PUT</th></tr></thead>
          <tbody>{rows.map(r => {
            const ce = live(r.ce), pe = live(r.pe);
            const itmCe = spot != null && r.strike < spot, itmPe = spot != null && r.strike > spot;
            return <tr key={r.strike} className={r.atm ? 'atm' : ''}>
              <td className="pt-bs">{r.ce && <><button className="b" disabled={busy} onClick={() => void pick(r.ce, 'CE', r.strike).then(p => p && order(p, 'BUY'))} title="Paper BUY">B</button>
                <button className="s" disabled={busy} onClick={() => void pick(r.ce, 'CE', r.strike).then(p => p && order(p, 'SELL'))} title="Paper SELL (close a long)">S</button></>}</td>
              <td className={`num pt-px ${itmCe ? 'itm' : ''} ${picked?.id === r.ce?.instrumentId ? 'on' : ''}`} onClick={() => void pick(r.ce, 'CE', r.strike)}>{ce ? inr(ce.price) : '—'}{ce && !ce.live && <small>snap</small>}</td>
              <td className="num pt-strike">{inr(r.strike).replace(/\.00$/, '')}</td>
              <td className={`num pt-px ${itmPe ? 'itm' : ''} ${picked?.id === r.pe?.instrumentId ? 'on' : ''}`} onClick={() => void pick(r.pe, 'PE', r.strike)}>{pe ? inr(pe.price) : '—'}{pe && !pe.live && <small>snap</small>}</td>
              <td className="pt-bs">{r.pe && <><button className="b" disabled={busy} onClick={() => void pick(r.pe, 'PE', r.strike).then(p => p && order(p, 'BUY'))} title="Paper BUY">B</button>
                <button className="s" disabled={busy} onClick={() => void pick(r.pe, 'PE', r.strike).then(p => p && order(p, 'SELL'))} title="Paper SELL (close a long)">S</button></>}</td>
            </tr>;
          })}</tbody>
        </table>}
        <div className="pt-ticket">
          {!picked ? <span className="dim">Pick a CE / PE to trade.</span> : <>
            <b>{picked.symbol}</b>
            <label>Lots <input type="number" min={1} max={50} value={lots} onChange={e => setLots(Math.max(1, Math.round(Number(e.target.value)) || 1))} /></label>
            <span className="dim">= {lots * (picked.lotSize ?? 1)} qty{picked.lotSize ? ` (lot ${picked.lotSize})` : ''}</span>
            <button className="pt-buy" disabled={busy || pickedLtp == null} onClick={() => void order(picked, 'BUY')}>BUY {inr(pickedLtp)}</button>
            <button className="pt-sell" disabled={busy || !position} onClick={() => position && void order(picked, 'SELL', position.quantity)}>EXIT {position ? position.quantity : ''}</button>
          </>}
        </div>
      </Panel>
    </div>

    <Panel title="Positions" badge={<span className={`num ${tone(totalPnl)}`}>{signedInr(totalPnl)}</span>}
      actions={<button onClick={() => void refreshAccount()}>Refresh</button>}>
      {!positions.length ? <Empty>No open paper position.</Empty> : <div className="table-scroll"><table className="grid-table">
        <thead><tr><th>Contract</th><th className="num">Qty</th><th className="num">Avg</th><th className="num">LTP</th><th className="num">P&amp;L</th><th></th></tr></thead>
        <tbody>{positions.map(p => <tr key={p.instrumentId}>
          <td>{p.symbol ?? `#${p.instrumentId}`}</td><td className="num">{p.quantity}</td><td className="num">{inr(p.averagePricePaise)}</td>
          <td className="num">{inr(p.ltp)}</td><td className={`num ${tone(p.pnl)}`}>{signedInr(p.pnl)}</td>
          <td><button className="pt-sell sm" disabled={busy || p.ltp == null} onClick={() => void order({ id: p.instrumentId, type: 'CE', strike: 0, symbol: p.symbol ?? `#${p.instrumentId}`, lotSize: null }, 'SELL', p.quantity)}>Exit</button></td>
        </tr>)}</tbody>
      </table></div>}
      <p className="fine">Cash {inr(account?.cashPaise)} of {inr(account?.startingCashPaise)} · last update {istTime(Date.now())} · P&amp;L before charges. Paper only — nothing is sent to Sahi.</p>
    </Panel>
  </div>;
}
