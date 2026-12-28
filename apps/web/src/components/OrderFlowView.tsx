import { useEffect, useRef, useState } from 'react';
import { CandlestickSeries, ColorType, HistogramSeries, createChart, type IChartApi, type ISeriesApi, type UTCTimestamp } from 'lightweight-charts';
import type { CandleFlowResponse, InstrumentSummary, LiveTick, OrderFlowSnapshot, StreamMode } from '@flow/shared';
import { api, isAbort } from '../lib/api';
import { compactQty, inr, istTime, qty } from '../lib/format';
import { DepthPanel, OrderFlowPanel } from './MarketDepth';
import { Footprint } from './Footprint';
import { CapturePanel } from './CapturePanel';
import { Badge, Empty, Panel, Segmented } from './ui';

const IST_OFFSET_S = 19_800;
const toTime = (ms: number) => (Math.floor(ms / 1000) + IST_OFFSET_S) as UTCTimestamp;
const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const SIZES = ['1m', '5m'] as const;
const VIEWS = ['Footprint', 'Candles'] as const;

type Props = { instrument: InstrumentSummary; tick: LiveTick | undefined; snapshot: OrderFlowSnapshot | undefined; mode: StreamMode; onDepthMode: () => void; notify: (m: string) => void };

/**
 * Order flow inside each candle, built LIVE from the stream (no history): estimated buy/sell volume and delta per candle
 * (tick rule — an estimate, not exchange trade-side data), the visible book at the candle close and the largest bid/ask
 * level seen in the candle. Broker depth is not the full exchange order book.
 */
export function OrderFlowView({ instrument, tick, snapshot, mode, onDepthMode, notify }: Props) {
  const [size, setSize] = useState<typeof SIZES[number]>('1m');
  const [view, setView] = useState<typeof VIEWS[number]>('Footprint');
  const [data, setData] = useState<CandleFlowResponse | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const price = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const delta = useRef<ISeriesApi<'Histogram'> | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const load = () => api<CandleFlowResponse>(`/api/orderflow/${instrument.id}/candles?size=${size}`, { signal: controller.signal })
      .then(setData).catch(e => { if (!isAbort(e)) notify((e as Error).message); });
    void load();
    const timer = window.setInterval(load, 3000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [instrument.id, size, notify]);

  useEffect(() => {
    if (!host.current) return;
    const up = css('--up'), down = css('--down');
    const c = createChart(host.current, { autoSize: true, layout: { background: { type: ColorType.Solid, color: 'transparent' }, textColor: css('--text-3'), fontFamily: css('--font-mono'), fontSize: 11, attributionLogo: false },
      grid: { vertLines: { color: css('--grid') }, horzLines: { color: css('--grid') } }, rightPriceScale: { borderColor: css('--line') }, timeScale: { borderColor: css('--line'), timeVisible: true, secondsVisible: false } });
    price.current = c.addSeries(CandlestickSeries, { upColor: up, downColor: down, borderVisible: false, wickUpColor: up, wickDownColor: down });
    price.current.priceScale().applyOptions({ scaleMargins: { top: 0.06, bottom: 0.34 } });
    delta.current = c.addSeries(HistogramSeries, { priceScaleId: 'delta', lastValueVisible: false, priceLineVisible: false, title: 'Δ est' });
    c.priceScale('delta').applyOptions({ scaleMargins: { top: 0.72, bottom: 0 } });
    chart.current = c;
    return () => { c.remove(); chart.current = null; price.current = null; delta.current = null; };
  }, []);

  useEffect(() => {
    if (!price.current || !delta.current) return;
    const up = css('--up'), down = css('--down');
    const cs = data?.candles ?? [];
    price.current.setData(cs.map(c => ({ time: toTime(c.time), open: c.open / 100, high: c.high / 100, low: c.low / 100, close: c.close / 100 })));
    delta.current.setData(cs.map(c => ({ time: toTime(c.time), value: c.delta, color: c.delta >= 0 ? up : down })));
    chart.current?.timeScale().fitContent();
  }, [data]);

  const rows = [...(data?.candles ?? [])].reverse().slice(0, 40);
  const anyDepth = data?.candles.some(c => c.depth) ?? false;
  return <><CapturePanel /><div className="of-grid">
    <Panel title="Order flow per candle" className="of-main"
      badge={<><Badge kind="info" title="Buy/sell split against the previous best bid/ask (tick rule without depth) from quote volume changes — not exchange trade-side data">ESTIMATED</Badge>{data && !anyDepth ? <Badge kind="warn" title="Without DEPTH ticks the book columns use total buy/sell quantity">no depth yet</Badge> : null}</>}
      actions={<><Segmented label="View" options={VIEWS} value={view} onChange={setView} /><Segmented label="Candle size" options={SIZES} value={size} onChange={setSize} /></>}>
      {view === 'Footprint' && data?.candles.length ? <Footprint candles={data.candles} tickSize={data.tickSize} /> : null}
      <div className="chart-wrap of-chart" style={view === 'Footprint' && data?.candles.length ? { display: 'none' } : undefined}>
        <div ref={host} className="chart" />
        {!data?.candles.length && <div className="chart-overlay"><span>No live order flow for {instrument.symbol ?? instrument.companyName} yet — it builds while the market is open and this tab (or the Chart) streams the instrument{mode !== 'DEPTH' ? ' in DEPTH mode' : ''}. Indices have no traded volume: use a future, option or stock for a footprint.</span></div>}
      </div>
      {view === 'Candles' && rows.length > 0 && <table className="lv-table of-table">
        <thead><tr><th>Time</th><th className="num">Close</th><th className="num">Volume</th><th className="num">Buy est</th><th className="num">Sell est</th><th className="num">Δ est</th><th>Buy / sell</th><th className="num">Book bid : ask</th><th className="num">Biggest bid</th><th className="num">Biggest ask</th></tr></thead>
        <tbody>{rows.map(c => {
          const total = c.buyEst + c.sellEst; const buyPct = total ? c.buyEst / total * 100 : 50;
          return <tr key={c.time}>
            <td>{istTime(c.time).slice(0, 5)}</td><td className="num">{inr(c.close)}</td><td className="num">{compactQty(c.volume)}</td>
            <td className="num up">{compactQty(c.buyEst)}</td><td className="num down">{compactQty(c.sellEst)}</td>
            <td className={`num ${c.delta >= 0 ? 'up' : 'down'}`}>{c.delta >= 0 ? '+' : ''}{compactQty(c.delta)}</td>
            <td><div className="of-bar" title={`${buyPct.toFixed(0)} % buy (estimated)`}><i style={{ width: `${buyPct}%` }} /></div></td>
            <td className="num">{compactQty(c.bidTotal)} : {compactQty(c.askTotal)} {c.imbalance != null && <span className={c.imbalance >= 0 ? 'up' : 'down'}>({c.imbalance >= 0 ? '+' : ''}{(c.imbalance * 100).toFixed(0)}%)</span>}</td>
            <td className="num">{c.bigBid ? `${qty(c.bigBid.qty)} @ ${inr(c.bigBid.price)}` : '—'}</td>
            <td className="num">{c.bigAsk ? `${qty(c.bigAsk.qty)} @ ${inr(c.bigAsk.price)}` : '—'}</td>
          </tr>; })}</tbody>
      </table>}
      <p className="fine">{data?.note ?? 'Live only — no history exists for this data.'} {data?.since ? `Collecting since ${istTime(data.since).slice(0, 5)} IST.` : ''}</p>
    </Panel>
    <div className="side-col">
      <DepthPanel tick={tick} mode={mode} onDepthMode={onDepthMode} />
      {snapshot ? <OrderFlowPanel snapshot={snapshot} mode={mode} /> : <Panel title="Order flow"><Empty>Waiting for quote ticks…</Empty></Panel>}
    </div>
  </div></>;
}
