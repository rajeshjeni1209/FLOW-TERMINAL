import { useEffect, useMemo, useRef } from 'react';
import { CandlestickSeries, ColorType, LineStyle, createChart, type IChartApi, type IPriceLine, type ISeriesApi, type UTCTimestamp } from 'lightweight-charts';
import type { PracticeContract, PracticeDay } from '@flow/shared';
import { inr } from '../lib/format';
import { Empty } from './ui';

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const dayStartS = (date: string) => Date.parse(`${date}T00:00:00Z`) / 1000; // chart time: IST wall clock as UTC seconds
const SPAN = 6;
export type Pick = { type: 'CE' | 'PE'; strike: number };

/** Price of a contract at the replay clock: close of the last recorded minute ≤ clock (no look-ahead). */
export function priceAt(c: PracticeContract | undefined, clock: number): number | null {
  if (!c) return null; let p: number | null = null;
  for (const b of c.bars) { if (b[0] > clock) break; p = b[2]; }
  return p;
}

/**
 * Candles of the picked contract up to the replay clock. The recorded series has only each minute's open and close, so
 * a candle's high / low are the highest / lowest of those opens and closes (an approximation, labelled on screen).
 */
export function ReplayOptionChart({ day, pick, clock, size, entry }: { day: PracticeDay | null; pick: Pick | null; clock: number; size: 1 | 5; entry: number | null }) {
  const host = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const series = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const line = useRef<IPriceLine | null>(null);
  const count = useRef(0);
  const contract = day && pick ? day.contracts.find(c => c.type === pick.type && c.strike === pick.strike) : undefined;

  useEffect(() => {
    if (!host.current) return;
    const up = css('--up'), down = css('--down');
    const c = createChart(host.current, { autoSize: true, layout: { background: { type: ColorType.Solid, color: 'transparent' }, textColor: css('--text-3'), fontFamily: css('--font-mono'), fontSize: 11, attributionLogo: false },
      grid: { vertLines: { color: css('--grid') }, horzLines: { color: css('--grid') } }, rightPriceScale: { borderColor: css('--line') }, timeScale: { borderColor: css('--line'), timeVisible: true, secondsVisible: false, rightOffset: 6 } });
    series.current = c.addSeries(CandlestickSeries, { upColor: up, downColor: down, borderVisible: false, wickUpColor: up, wickDownColor: down });
    chart.current = c;
    return () => { c.remove(); chart.current = null; series.current = null; line.current = null; };
  }, [contract != null]);

  useEffect(() => {
    const s = series.current; if (!s) return;
    if (!day || !contract) { s.setData([]); return; }
    const base = dayStartS(day.date); const by = new Map<number, number[]>();
    for (const [m, o, cl] of contract.bars) { if (m > clock) break; const b = 555 + Math.floor((m - 555) / size) * size; (by.get(b) ?? by.set(b, []).get(b)!).push(o, cl); }
    s.setData([...by].map(([b, v]) => ({ time: (base + b * 60) as UTCTimestamp, open: v[0] / 100, high: Math.max(...v) / 100, low: Math.min(...v) / 100, close: v[v.length - 1] / 100 })));
    if (by.size !== count.current) { count.current = by.size; chart.current?.timeScale().fitContent(); }
    if (line.current) { s.removePriceLine(line.current); line.current = null; }
    if (entry != null) line.current = s.createPriceLine({ price: entry / 100, title: 'Entry', color: css('--accent'), lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true });
  }, [day, contract, clock, size, entry]);

  if (!contract) return <div className="pt-chart pt-empty">Click a CE / PE price in the chain to open its chart.</div>;
  return <div className="pt-chart practice-option-chart"><div ref={host} className="chart" /></div>;
}

/** Option chain at the replay clock (ATM ±6 of the strikes recorded that day) with B buttons. */
export function ReplayChain({ day, clock, spot, pick, holding, disabled, onPick, onBuy }: {
  day: PracticeDay | null; clock: number; spot: number | null; pick: Pick | null; holding: Pick | null; disabled: boolean;
  onPick: (p: Pick) => void; onBuy: (p: Pick) => void;
}) {
  const rows = useMemo(() => {
    if (!day) return [];
    const strikes = [...new Set(day.contracts.map(c => c.strike))].sort((a, b) => a - b);
    if (!strikes.length) return [];
    let atm = 0; if (spot != null) strikes.forEach((k, i) => { if (Math.abs(k - spot) < Math.abs(strikes[atm] - spot)) atm = i; });
    return strikes.slice(Math.max(0, atm - SPAN), atm + SPAN + 1).map(k => ({
      strike: k, atm: k === strikes[atm],
      ce: priceAt(day.contracts.find(c => c.type === 'CE' && c.strike === k), clock), pe: priceAt(day.contracts.find(c => c.type === 'PE' && c.strike === k), clock)
    }));
  }, [day, clock, spot]);
  if (!day) return <Empty>Load a day.</Empty>;
  if (!rows.length) return <Empty>No option contracts recorded for this day.</Empty>;
  const cell = (type: 'CE' | 'PE', strike: number, price: number | null) => {
    const on = pick?.type === type && pick.strike === strike, held = holding?.type === type && holding.strike === strike;
    const itm = spot != null && (type === 'CE' ? strike < spot : strike > spot);
    return <td className={`num pt-px ${itm ? 'itm' : ''} ${on ? 'on' : ''} ${held ? 'held' : ''}`} onClick={() => price != null && onPick({ type, strike })}>{price == null ? '—' : inr(price)}</td>;
  };
  const buy = (type: 'CE' | 'PE', strike: number, price: number | null) =>
    <button className="b" disabled={disabled || price == null} onClick={() => onBuy({ type, strike })} title={`Buy ${type} ${strike / 100} at the next minute's open`}>B</button>;
  return <table className="pt-ladder">
    <thead><tr><th>CALL</th><th /><th>Strike</th><th /><th>PUT</th></tr></thead>
    <tbody>{rows.map(r => <tr key={r.strike} className={r.atm ? 'atm' : ''}>
      <td className="pt-bs">{buy('CE', r.strike, r.ce)}</td>{cell('CE', r.strike, r.ce)}
      <td className="num pt-strike">{inr(r.strike).replace(/\.00$/, '')}</td>
      {cell('PE', r.strike, r.pe)}<td className="pt-bs">{buy('PE', r.strike, r.pe)}</td>
    </tr>)}</tbody>
  </table>;
}
