import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CandlestickSeries, ColorType, LineStyle, createChart, createSeriesMarkers, type IChartApi, type IPriceLine, type ISeriesApi, type ISeriesMarkersPluginApi, type Time, type UTCTimestamp } from 'lightweight-charts';
import { minuteLabel, type InstrumentSummary, type PracticeContract, type PracticeDay, type PracticeRange, type PracticeSummary, type PracticeTrade } from '@flow/shared';
import { api, isAbort } from '../lib/api';
import { inr, instrumentLabel, signedInr } from '../lib/format';
import { levelLine, levelName } from '../lib/levels';
import { Badge, Empty, Panel, Segmented, Spinner, Stat } from './ui';
import { ReplayChain, ReplayOptionChart, priceAt, type Pick } from './ReplayOptions';

const IST_OFFSET_S = 19_800;
const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const SPEEDS = ['1×', '5×', '15×'] as const;
const SPEED_MIN_PER_S: Record<typeof SPEEDS[number], number> = { '1×': 1, '5×': 5, '15×': 15 };
const hhmm = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
const dayStartS = (date: string) => Date.parse(`${date}T00:00:00Z`) / 1000; // chart time: IST wall clock as UTC seconds
const lastAtOrBefore = (c: PracticeContract | undefined, m: number) => { if (!c) return null; let r: [number, number, number] | null = null; for (const b of c.bars) { if (b[0] > m) break; r = b; } return r; };
const prevWeekday = () => { const d = new Date(Date.now() + 19_800_000 - 86_400_000); while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); };

type Position = { type: 'CE' | 'PE'; strike: number; lots: number; entryClick: number };

/**
 * Practice (paper) trading on a replayed day: the day plays minute by minute with that day's support/resistance levels
 * and level events (each shown only once it had happened). Buy CE near support, Buy PE near resistance, exit any time.
 * Fills are computed by the server from the recorded prices (next minute's open). No order is ever sent.
 */
export function PracticeView({ instrument, notify }: { instrument: InstrumentSummary | null; notify: (m: string, kind?: 'error' | 'info') => void }) {
  const [range, setRange] = useState<PracticeRange | null>(null);
  const [date, setDate] = useState(() => { try { return localStorage.getItem('flow.practiceDate') ?? prevWeekday(); } catch { return prevWeekday(); } });
  const [day, setDay] = useState<PracticeDay | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [clock, setClock] = useState(555);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<typeof SPEEDS[number]>('1×');
  const [lots, setLots] = useState(2);
  const [stopPct, setStopPct] = useState('');
  const [targetPct, setTargetPct] = useState('');
  const [pos, setPos] = useState<Position | null>(null);
  const [journal, setJournal] = useState<{ trades: PracticeTrade[]; summary: PracticeSummary } | null>(null);
  const busy = useRef(false);
  const [pick, setPick] = useState<Pick | null>(null);
  const [optSize, setOptSize] = useState<'1m' | '5m'>('5m');

  useEffect(() => { api<PracticeRange>('/api/practice/range').then(setRange).catch(e => notify((e as Error).message)); }, [notify]);
  const refreshJournal = useCallback(() => api<{ trades: PracticeTrade[]; summary: PracticeSummary }>('/api/practice/trades').then(setJournal).catch(e => notify((e as Error).message)), [notify]);
  useEffect(() => { void refreshJournal(); }, [refreshJournal]);

  const load = useCallback(() => {
    if (!instrument) return;
    try { localStorage.setItem('flow.practiceDate', date); } catch { /* storage unavailable */ }
    const controller = new AbortController();
    setLoading(true); setError(null); setPlaying(false); setPos(null); setDay(null); setPick(null);
    api<PracticeDay>(`/api/practice/day?instrument_id=${instrument.id}&date=${date}`, { signal: controller.signal })
      .then(d => { setDay(d); setClock(d.spot[0]?.[0] ?? 555); })
      .catch(e => { if (!isAbort(e)) setError((e as Error).message); })
      .finally(() => setLoading(false));
    return () => controller.abort();
  }, [instrument, date]);

  const lastMinute = day?.spot.at(-1)?.[0] ?? 929;
  const spotAt = useMemo(() => { if (!day) return null; let p: number | null = null; for (const [m, v] of day.spot) { if (m > clock) break; p = v; } return p; }, [day, clock]);
  const strikes = useMemo(() => [...new Set(day?.contracts.map(c => c.strike) ?? [])].sort((a, b) => a - b), [day]);
  const atm = spotAt == null || !strikes.length ? null : strikes.reduce((a, k) => Math.abs(k - spotAt) < Math.abs(a - spotAt) ? k : a, strikes[0]);
  const contract = (type: 'CE' | 'PE', strike: number | null) => day?.contracts.find(c => c.type === type && c.strike === strike);
  const ce = lastAtOrBefore(contract('CE', atm), clock), pe = lastAtOrBefore(contract('PE', atm), clock);
  const tradesToday = journal?.trades.filter(t => t.instrumentId === instrument?.id && t.date === date).length ?? 0;
  const lot = day?.lotSize ?? 1;

  // Open position: the fill is the first recorded open after the click (known once the clock has passed it).
  const posContract = pos ? contract(pos.type, pos.strike) : undefined;
  const entryBar = posContract?.bars.find(b => b[0] > (pos?.entryClick ?? 0));
  const entryPrice = entryBar && clock >= entryBar[0] ? Math.round(entryBar[1] * 1.005) : null;
  const markBar = lastAtOrBefore(posContract, clock);
  const mtm = pos && entryPrice != null && markBar ? (markBar[2] - entryPrice) * pos.lots * lot : null; // paise

  const exit = useCallback(async (reason: 'MANUAL' | 'STOP' | 'TARGET' | 'DAY_END', at = clock) => {
    if (!pos || !instrument || busy.current) return;
    busy.current = true;
    try {
      const t = await api<PracticeTrade>('/api/practice/trades', { body: { instrumentId: instrument.id, date, type: pos.type, strike: pos.strike, lots: pos.lots, entryClick: pos.entryClick, exitClick: at, reason } });
      setPos(null); setPlaying(p => (reason === 'MANUAL' ? p : false));
      notify(`${pos.type} ${inr(pos.strike)} closed (${reason.toLowerCase()}): net ${signedInr(Math.round(t.net * 100))}${t.flags.length ? ` — ${t.flags.join('; ')}` : ''}`, t.net >= 0 ? 'info' : 'error');
      void refreshJournal();
    } catch (e) { notify((e as Error).message); } finally { busy.current = false; }
  }, [pos, instrument, date, clock, notify, refreshJournal]);

  // Auto stop / target on the minute close; day end closes the position.
  useEffect(() => {
    if (!pos || entryPrice == null || !markBar || busy.current) return;
    const ret = markBar[2] / entryPrice - 1; const sl = Number(stopPct) / 100, tg = Number(targetPct) / 100;
    if (stopPct && sl > 0 && ret <= -sl) void exit('STOP');
    else if (targetPct && tg > 0 && ret >= tg) void exit('TARGET');
    else if (clock >= lastMinute) void exit('DAY_END');
  }, [clock]); // eslint-disable-line react-hooks/exhaustive-deps

  // Replay clock.
  useEffect(() => {
    if (!playing || !day) return;
    const timer = window.setInterval(() => setClock(c => { if (c >= lastMinute) { setPlaying(false); return c; } return c + 1; }), 1000 / SPEED_MIN_PER_S[speed]);
    return () => window.clearInterval(timer);
  }, [playing, speed, day, lastMinute]);

  // Chart: 5-minute candles built from the minutes up to the clock (the forming candle included), levels and past events.
  const host = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const series = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const markers = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const lines = useRef<IPriceLine[]>([]);
  const barCount = useRef(0);
  useEffect(() => {
    if (!host.current) return;
    const up = css('--up'), down = css('--down');
    const c = createChart(host.current, { autoSize: true, layout: { background: { type: ColorType.Solid, color: 'transparent' }, textColor: css('--text-3'), fontFamily: css('--font-mono'), fontSize: 11, attributionLogo: false },
      grid: { vertLines: { color: css('--grid') }, horzLines: { color: css('--grid') } }, rightPriceScale: { borderColor: css('--line') }, timeScale: { borderColor: css('--line'), timeVisible: true, secondsVisible: false, rightOffset: 6 } });
    series.current = c.addSeries(CandlestickSeries, { upColor: up, downColor: down, borderVisible: false, wickUpColor: up, wickDownColor: down });
    markers.current = createSeriesMarkers(series.current, []);
    chart.current = c;
    return () => { c.remove(); chart.current = null; series.current = null; markers.current = null; lines.current = []; };
  }, [instrument != null]); // the chart host only exists once an instrument is selected
  useEffect(() => {
    const s = series.current; if (!s || !markers.current) return;
    if (!day) { s.setData([]); markers.current.setMarkers([]); return; }
    const base = dayStartS(day.date); const by = new Map<number, number[]>();
    for (const [m, p] of day.spot) { if (m > clock) break; const b = 555 + Math.floor((m - 555) / 5) * 5; (by.get(b) ?? by.set(b, []).get(b)!).push(p); }
    s.setData([...by].map(([b, v]) => ({ time: (base + b * 60) as UTCTimestamp, open: v[0] / 100, high: Math.max(...v) / 100, low: Math.min(...v) / 100, close: v[v.length - 1] / 100 })));
    if (by.size !== barCount.current) { barCount.current = by.size; chart.current?.timeScale().fitContent(); } // keep the whole session in view as candles form
    const up = css('--up'), down = css('--down'), grey = css('--text-3');
    const nowMs = Date.parse(`${day.date}T00:00:00Z`) - IST_OFFSET_S * 1000 + clock * 60_000 + 60_000; // end of the clock minute (IST)
    markers.current.setMarkers(day.signals.filter(x => x.time <= nowMs).map(x => {
      const counted = x.inWindow && !x.overLimit; const m = Math.round((x.candleTime - (Date.parse(`${day.date}T00:00:00Z`) - IST_OFFSET_S * 1000)) / 60_000);
      return { time: (base + m * 60) as UTCTimestamp, position: x.side === 'BULLISH' ? 'belowBar' as const : 'aboveBar' as const, color: counted ? (x.side === 'BULLISH' ? up : down) : grey,
        shape: counted ? (x.side === 'BULLISH' ? 'arrowUp' as const : 'arrowDown' as const) : 'circle' as const, size: counted ? 1.4 : 0.5, text: counted ? `${x.type === 'BREAKOUT' ? 'BRK' : 'REJ'} ${x.level} #${x.seq}` : '' };
    }));
    for (const l of lines.current) s.removePriceLine(l);
    const spot = spotAt ?? day.spot[0][1];
    lines.current = day.levels.filter(l => (l.kind !== 'ORH' && l.kind !== 'ORL') || clock >= 569).map(l => s.createPriceLine(levelLine(l, spot)));
  }, [day, clock, spotAt, instrument != null]);
  useEffect(() => { if (day) chart.current?.timeScale().fitContent(); }, [day]);

  const buy = (type: 'CE' | 'PE') => { if (atm == null || pos) return; setPos({ type, strike: atm, lots, entryClick: clock }); setPick({ type, strike: atm }); };
  /** Buy any strike from the chain (fills at the next recorded minute's open, like the ATM buttons). */
  const buyPick = (p: Pick) => { if (pos || clock >= lastMinute) return; setPos({ type: p.type, strike: p.strike, lots, entryClick: clock }); setPick(p); };
  // Open the ATM CE chart when a day loads.
  useEffect(() => { if (day && !pick && atm != null) setPick({ type: 'CE', strike: atm }); }, [day, atm != null]); // eslint-disable-line react-hooks/exhaustive-deps
  const pickPrice = pick ? priceAt(contract(pick.type, pick.strike), clock) : null;
  const warnings = [
    clock < hhmm(day?.window.start ?? '09:30') || clock > hhmm(day?.window.end ?? '11:00') ? `Outside ${day?.window.start ?? '09:30'}–${day?.window.end ?? '11:00'}` : null,
    tradesToday >= (day?.window.maxPerDay ?? 2) ? `Already ${tradesToday} trades on this day (limit ${day?.window.maxPerDay ?? 2})` : null,
    lots > 2 ? `${lots} lots — over your 2-lot rule` : null
  ].filter(Boolean) as string[];

  if (!instrument) return <Empty>Pick an index (e.g. SENSEX) with <kbd>Ctrl K</kbd> to practise on a past day.</Empty>;
  const dsCov = range?.dataset.find(d => d.symbol === day?.symbol);
  return <div className="practice">
    <Panel title={`Replay practice · ${instrumentLabel(instrument)}`} badge={day ? <Badge kind="info" title={day.warnings.join(' ')}>{day.source === 'DATASET' ? 'Dataset 1m' : 'Sahi 1m'}</Badge> : undefined}
      actions={<>
        <input type="date" value={date} min={range?.dataset[0]?.from} onChange={e => setDate(e.target.value)} aria-label="Practice date" />
        <button onClick={load} disabled={loading}>{loading ? 'Loading…' : 'Load day'}</button>
      </>}>
      <div className="practice-bar">
        <button onClick={() => setPlaying(p => !p)} disabled={!day}>{playing ? '❚❚ Pause' : '▶ Play'}</button>
        <button onClick={() => setClock(c => Math.min(lastMinute, c + 1))} disabled={!day || playing}>+1 min</button>
        <button onClick={() => setClock(c => Math.min(lastMinute, c + 5))} disabled={!day || playing}>+5 min</button>
        <Segmented label="Speed" options={SPEEDS} value={speed} onChange={setSpeed} />
        <b className="practice-clock">{minuteLabel(clock)} IST</b>
        <span className="dim">{day ? `${day.symbol} ${day.date}${day.expiry ? ` · expiry ${day.expiry}` : ''}` : range ? `Dataset ${range.dataset.map(d => `${d.symbol} ${d.from}→${d.to}`).join(', ')}; later days from Sahi` : ''}</span>
      </div>
      <div className="chart-wrap practice-chart">
        <div ref={host} className="chart" />
        {(!day || loading || error) && <div className="chart-overlay">{loading ? <Spinner /> : error ? <span className="error-text">{error}</span> : <span>Pick a date and press <b>Load day</b>. Then Play: the day unfolds minute by minute.</span>}</div>}
      </div>
    </Panel>

    <div className="practice-side">
      <Panel title="Trade">
        <div className="stat-grid">
          <Stat label="Index" value={inr(spotAt)} />
          <Stat label="ATM strike" value={inr(atm)} />
          <Stat label={`CE ${inr(atm)}`} value={inr(ce?.[2])} tone="up" />
          <Stat label={`PE ${inr(atm)}`} value={inr(pe?.[2])} tone="down" />
        </div>
        <div className="practice-inputs">
          <label>Lots <input type="number" min={1} value={lots} onChange={e => setLots(Math.max(1, Number(e.target.value) || 1))} /></label>
          <label>Stop % <input type="number" min={0} placeholder="off" value={stopPct} onChange={e => setStopPct(e.target.value)} /></label>
          <label>Target % <input type="number" min={0} placeholder="off" value={targetPct} onChange={e => setTargetPct(e.target.value)} /></label>
        </div>
        {warnings.length > 0 && !pos && <ul className="practice-warn">{warnings.map(w => <li key={w}>⚠ {w}</li>)}</ul>}
        {!pos ? <div className="practice-actions">
          {pick && (pick.strike !== atm) && <button className="buy-pick" disabled={!day || pickPrice == null || clock >= lastMinute} onClick={() => buyPick(pick)}>Buy {pick.type} {inr(pick.strike)} @ {inr(pickPrice)}<small>selected in the chain</small></button>}
          <button className="buy-ce" disabled={!day || atm == null || !ce || clock >= lastMinute} onClick={() => buy('CE')}>▲ Buy CE {inr(atm)}<small>near support</small></button>
          <button className="buy-pe" disabled={!day || atm == null || !pe || clock >= lastMinute} onClick={() => buy('PE')}>▼ Buy PE {inr(atm)}<small>near resistance</small></button>
        </div> : <div className="practice-pos">
          <div><b>{pos.type} {inr(pos.strike)}</b> × {pos.lots} lot{pos.lots > 1 ? 's' : ''} ({pos.lots * lot} qty) · clicked {minuteLabel(pos.entryClick)}</div>
          <div>Entry {entryPrice != null ? inr(entryPrice) : <span className="dim">fills at the next minute's open…</span>} · Now {inr(markBar?.[2])}</div>
          <div className={mtm == null ? '' : mtm >= 0 ? 'up' : 'down'}>Open P&amp;L {mtm == null ? '—' : signedInr(mtm)} <span className="dim">(before charges)</span></div>
          <button onClick={() => void exit('MANUAL')} disabled={entryPrice == null}>Exit now</button>
        </div>}
        <p className="fine">Fills: next minute's open of the recorded premium, 0.5 % slippage, option charges. Practice only — no order is sent.{day?.lotSize ? ` Lot ${day.lotSize} (today's scrip-master lot).` : ''}</p>
      </Panel>
      <Panel title="Levels now">
        {!day ? <Empty>Load a day.</Empty> : <ul className="sig-list">
          {day.levels.filter(l => (l.kind !== 'ORH' && l.kind !== 'ORL') || clock >= 569).sort((a, b) => b.price - a.price).map(l =>
            <li key={`${l.kind}${l.price}`} className={`sig ${spotAt != null && l.price > spotAt ? 'down' : 'up'}`}><span className="sig-time" title={l.label}>{levelName(l, spotAt)}</span><span>{inr(l.price)}</span><span className="dim">{spotAt != null ? signedInr(l.price - spotAt) : ''}</span></li>)}
        </ul>}
      </Panel>
    </div>

    <div className="practice-options">
      <Panel title={pick ? `${day?.symbol ?? ''} ${inr(pick.strike)} ${pick.type} · ${optSize}` : 'Option chart'}
        badge={pick ? <span className="num">{inr(pickPrice)}</span> : undefined}
        actions={<Segmented label="Option candle size" options={['1m', '5m'] as const} value={optSize} onChange={setOptSize} />}>
        <ReplayOptionChart day={day} pick={pick} clock={clock} size={optSize === '1m' ? 1 : 5}
          entry={pos && pick && pos.type === pick.type && pos.strike === pick.strike ? entryPrice : null} />
        <p className="fine">Recorded premium up to the replay clock. The data has each minute's open and close only, so candle highs / lows are approximate.</p>
      </Panel>
      <Panel title="Option chain" badge={<span className="panel-sub">at {minuteLabel(clock)} · ATM ±6 of the recorded strikes</span>}>
        <ReplayChain day={day} clock={clock} spot={spotAt} pick={pick} holding={pos ? { type: pos.type, strike: pos.strike } : null}
          disabled={!day || !!pos || clock >= lastMinute} onPick={setPick} onBuy={buyPick} />
        {pos && <p className="fine">Exit the open position (Trade panel) before buying another.</p>}
      </Panel>
    </div>

    <Panel title="Practice journal" className="practice-journal" badge={journal ? <Badge>{journal.summary.trades} trades</Badge> : undefined}>
      {!journal?.trades.length ? <Empty>No practice trades yet.</Empty> : <>
        <div className="stat-grid">
          <Stat label="Net (after charges)" value={signedInr(Math.round(journal.summary.net * 100))} tone={journal.summary.net >= 0 ? 'up' : 'down'} />
          <Stat label="Win rate" value={`${(journal.summary.wins / journal.summary.trades * 100).toFixed(0)}%`} />
          <Stat label="Charges" value={inr(Math.round(journal.summary.charges * 100))} />
          <Stat label="Days" value={journal.summary.days} />
          <Stat label="Rule breaks" value={journal.summary.flagged} tone={journal.summary.flagged ? 'down' : undefined} />
        </div>
        <table className="lv-table journal-table"><thead><tr><th>Date</th><th>Option</th><th>Lots</th><th>In</th><th>Out</th><th>Net</th><th>Why</th><th /></tr></thead>
          <tbody>{journal.trades.map(t => <tr key={t.id}>
            <td>{t.date} {minuteLabel(t.entryMinute)}</td><td>{t.symbol} {inr(t.strike)} {t.type}</td><td>{t.lots}</td>
            <td className="num">{inr(t.entryPrice)}</td><td className="num">{inr(t.exitPrice)} <span className="dim">{minuteLabel(t.exitMinute)}</span></td>
            <td className={`num ${t.net >= 0 ? 'up' : 'down'}`}>{signedInr(Math.round(t.net * 100))}</td>
            <td>{t.reason.toLowerCase()}{t.flags.length ? <span className="down" title={t.flags.join('\n')}> ⚠ {t.flags.length}</span> : null}</td>
            <td><button className="link" onClick={() => api(`/api/practice/trades/${t.id}`, { method: 'DELETE' }).then(refreshJournal).catch(e => notify((e as Error).message))} aria-label="Delete trade">×</button></td>
          </tr>)}</tbody></table>
      </>}
      {dsCov && <p className="fine">Data for {dsCov.symbol}: dataset {dsCov.from} → {dsCov.to}; later days from Sahi.</p>}
    </Panel>
  </div>;
}
