import { useEffect, useRef, useState } from 'react';
import { CandlestickSeries, ColorType, CrosshairMode, HistogramSeries, createChart, createSeriesMarkers, type IChartApi, type ISeriesApi, type ISeriesMarkersPluginApi, type Time, type UTCTimestamp } from 'lightweight-charts';
import { CANDLE_SIZES, type Candle, type CandleSize, type LiveTick, type OrderBlockResponse } from '@flow/shared';
import { ZonesPrimitive, type DrawZone } from '../lib/zonesPrimitive';
import { CANDLE_MS, rangesFor, type Range } from '../lib/market';
import { Panel, Segmented, Spinner } from './ui';

// Lightweight Charts renders UTC; shifting by +05:30 makes the axis read in IST.
const IST_OFFSET_S = 19_800;
const toTime = (ms: number) => (Math.floor(ms / 1000) + IST_OFFSET_S) as UTCTimestamp;

const priceFormat = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

type Props = {
  candles: Candle[];
  size: CandleSize;
  range: Range;
  loading: boolean;
  error: string | null;
  liveTick: LiveTick | undefined;
  onSize: (s: CandleSize) => void;
  onRange: (r: Range) => void;
  onReload: () => void;
  /** Order blocks + breaks of structure from the server (closed candles only); null = not loaded. */
  structure?: OrderBlockResponse | null;
};

/** Chart overlay switches, remembered per browser. FVG / liquidity / sweeps join this list as they are built. */
const OVERLAYS = { orderBlocks: 'Order blocks', broken: 'Broken zones', bos: 'BOS' } as const;
type OverlayKey = keyof typeof OVERLAYS;
const DEFAULT_OVERLAYS: Record<OverlayKey, boolean> = { orderBlocks: true, broken: false, bos: true };
const loadOverlays = (): Record<OverlayKey, boolean> => {
  try { return { ...DEFAULT_OVERLAYS, ...JSON.parse(localStorage.getItem('flow.overlays') ?? '{}') }; } catch { return DEFAULT_OVERLAYS; }
};

const STATE_LABEL = { FRESH: 'Fresh', TESTED: 'Tested', BROKEN: 'Broken' } as const;

export function PriceChart({ candles, size, range, loading, error, liveTick, onSize, onRange, onReload, structure }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const price = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const volume = useRef<ISeriesApi<'Histogram'> | null>(null);
  const zonesLayer = useRef<ZonesPrimitive | null>(null);
  const markers = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const lastBar = useRef<{ time: number; open: number; high: number; low: number; close: number } | null>(null);
  const [overlays, setOverlays] = useState(loadOverlays);
  const toggle = (k: OverlayKey) => setOverlays(o => {
    const next = { ...o, [k]: !o[k] };
    try { localStorage.setItem('flow.overlays', JSON.stringify(next)); } catch { /* storage unavailable */ }
    return next;
  });

  useEffect(() => {
    if (!host.current) return;
    const up = css('--up'); const down = css('--down');
    const c = createChart(host.current, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: 'transparent' }, textColor: css('--text-3'), fontFamily: css('--font-mono'), fontSize: 11, attributionLogo: false },
      localization: { priceFormatter: (p: number) => priceFormat.format(p) },
      grid: { vertLines: { color: css('--grid') }, horzLines: { color: css('--grid') } },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: { borderColor: css('--line') },
      timeScale: { borderColor: css('--line'), rightOffset: 4 }
    });
    price.current = c.addSeries(CandlestickSeries, { upColor: up, downColor: down, borderVisible: false, wickUpColor: up, wickDownColor: down });
    volume.current = c.addSeries(HistogramSeries, { priceFormat: { type: 'volume' }, priceScaleId: 'vol', lastValueVisible: false, priceLineVisible: false });
    c.priceScale('vol').applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    price.current.priceScale().applyOptions({ scaleMargins: { top: 0.08, bottom: 0.22 } });
    chart.current = c;
    zonesLayer.current = new ZonesPrimitive();
    price.current.attachPrimitive(zonesLayer.current);
    markers.current = createSeriesMarkers(price.current, []);
    return () => { c.remove(); chart.current = null; price.current = null; volume.current = null; zonesLayer.current = null; markers.current = null; };
  }, []);

  // Order-block zones and BOS markers. Higher-timeframe zones get a thicker outline and their timeframe in the label.
  useEffect(() => {
    if (!zonesLayer.current || !markers.current) return;
    const up = css('--up'), down = css('--down'), grey = css('--text-3');
    const barTimes = candles.map(c => toTime(c.timestamp) as number);
    const zones: DrawZone[] = !overlays.orderBlocks || !structure ? [] : structure.zones
      .filter(z => overlays.broken || z.state !== 'BROKEN')
      .map(z => ({
        from: toTime(z.obTime), to: z.state === 'BROKEN' && z.brokenAt != null ? toTime(z.brokenAt) : null,
        top: z.top / 100, bottom: z.bottom / 100,
        color: z.state === 'BROKEN' ? grey : z.side === 'BULLISH' ? up : down,
        fillAlpha: z.state === 'FRESH' ? 0.16 : z.state === 'TESTED' ? 0.09 : 0.05,
        dashed: z.state !== 'FRESH',
        lineWidth: z.size === '1h' ? 2 : z.size === '15m' ? 1.5 : 1,
        label: `OB ${z.size} ${z.side === 'BULLISH' ? '▲' : '▼'} ${STATE_LABEL[z.state]}`
      }));
    zonesLayer.current.set(zones, barTimes);
    const first = barTimes[0] ?? 0;
    markers.current.setMarkers(!overlays.bos || !structure ? [] : structure.breaks
      .filter(b => toTime(b.time) >= first)
      .map(b => ({ time: toTime(b.time), position: b.side === 'BULLISH' ? 'aboveBar' as const : 'belowBar' as const,
        color: b.side === 'BULLISH' ? up : down, shape: b.side === 'BULLISH' ? 'arrowUp' as const : 'arrowDown' as const, text: 'BOS' })));
  }, [structure, candles, overlays]);

  useEffect(() => {
    if (!price.current || !volume.current || !chart.current) return;
    const upVol = css('--up-soft'); const downVol = css('--down-soft');
    const bars = candles.map(c => ({ time: toTime(c.timestamp), open: c.open / 100, high: c.high / 100, low: c.low / 100, close: c.close / 100 }));
    price.current.setData(bars);
    volume.current.setData(candles.map(c => ({ time: toTime(c.timestamp), value: c.volume, color: c.close >= c.open ? upVol : downVol })));
    chart.current.applyOptions({ timeScale: { timeVisible: size !== '1d', secondsVisible: false } });
    chart.current.timeScale().fitContent();
    const last = candles[candles.length - 1];
    lastBar.current = last ? { time: last.timestamp, open: last.open, high: last.high, low: last.low, close: last.close } : null;
  }, [candles, size]);

  // Update only the existing last candle when a live trade falls inside its interval. New candles are never synthesised.
  useEffect(() => {
    const bar = lastBar.current;
    const ts = liveTick?.lastTradeTime;
    if (!bar || !price.current || !liveTick || ts == null || liveTick.stale) return;
    if (ts < bar.time || ts >= bar.time + CANDLE_MS[size]) return;
    const p = liveTick.lastTradePricePaise;
    bar.high = Math.max(bar.high, p); bar.low = Math.min(bar.low, p); bar.close = p;
    price.current.update({ time: toTime(bar.time), open: bar.open / 100, high: bar.high / 100, low: bar.low / 100, close: bar.close / 100 });
  }, [liveTick, size]);

  const ranges = rangesFor(size);
  return <Panel className="chart-panel" title="Price" badge={<span className="panel-sub">Sahi OHLC · IST</span>}
    actions={<>
      <Segmented label="Timeframe" options={CANDLE_SIZES} value={size} onChange={onSize} />
      <Segmented label="Range" options={ranges} value={ranges.includes(range) ? range : ranges[ranges.length - 1]} onChange={onRange} />
      <button className="icon-btn" onClick={onReload} title="Reload candles" aria-label="Reload candles">↻</button>
    </>}>
    <div className="chart-overlays" role="group" aria-label="Chart overlays">
      {(Object.keys(OVERLAYS) as OverlayKey[]).map(k => <button key={k} type="button" className={`chip ${overlays[k] ? 'on' : ''}`} aria-pressed={overlays[k]} onClick={() => toggle(k)}>{OVERLAYS[k]}</button>)}
      {structure?.note && <span className="dim">{structure.note}</span>}
      {structure && !structure.note && <span className="dim">Zones: {structure.sizes.join(' · ')} · closed candles only</span>}
    </div>
    <div className="chart-wrap">
      <div ref={host} className="chart" />
      {(loading || error || !candles.length) && <div className="chart-overlay">
        {loading ? <Spinner /> : error ? <span className="error-text">{error}</span> : <span>No candles returned for this range.</span>}
      </div>}
    </div>
  </Panel>;
}
