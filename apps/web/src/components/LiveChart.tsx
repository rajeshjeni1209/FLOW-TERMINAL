import { useEffect, useRef, useState } from 'react';
import { CandlestickSeries, ColorType, LineStyle, createChart, createSeriesMarkers, type IChartApi, type IPriceLine, type ISeriesApi, type ISeriesMarkersPluginApi, type Time, type UTCTimestamp } from 'lightweight-charts';
import type { LiveTick } from '@flow/shared';
import { api, isAbort } from '../lib/api';
import { CANDLE_MS } from '../lib/market';

const IST_S = 19_800;
const toTime = (ms: number) => (Math.floor(ms / 1000) + IST_S) as UTCTimestamp;
const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
export const LIVE_SIZES = ['1m', '3m', '5m'] as const;
export type LiveSize = typeof LIVE_SIZES[number];
export interface ChartLine { price: number; title: string; tone: 'up' | 'down' | 'grey' | 'accent'; dashed?: boolean }
/** Arrow on the candle that opens at `time` (ms). */
export interface ChartMarker { time: number; side: 'BUY' | 'SELL'; text: string; dim?: boolean }

/** Open time (ms) of the candle containing `t`, aligned to 09:15 IST like Sahi's intraday candles. */
export function bucketStart(t: number, sizeMs: number): number {
  const sinceOpen = (t + IST_S * 1000) % 86_400_000 - 555 * 60_000;
  return t - (((sinceOpen % sizeMs) + sizeMs) % sizeMs);
}

/**
 * Intraday candles of one instrument (real Sahi candles, refreshed each minute) with the forming candle updated from live
 * ticks. Used by the paper terminal for the index and the selected option.
 */
export function LiveChart({ instrumentId, size, tick, lines = [], markers = [], empty }: { instrumentId: number | null; size: LiveSize; tick?: LiveTick; lines?: ChartLine[]; markers?: ChartMarker[]; empty: string }) {
  const host = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const series = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const last = useRef<{ time: number; open: number; high: number; low: number; close: number } | null>(null);
  const priceLines = useRef<IPriceLine[]>([]);
  const markerApi = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const [state, setState] = useState<{ loading: boolean; error: string | null; bars: number }>({ loading: false, error: null, bars: 0 });

  useEffect(() => {
    if (!host.current) return;
    const up = css('--up'), down = css('--down');
    const c = createChart(host.current, { autoSize: true, layout: { background: { type: ColorType.Solid, color: 'transparent' }, textColor: css('--text-3'), fontFamily: css('--font-mono'), fontSize: 11, attributionLogo: false },
      grid: { vertLines: { color: css('--grid') }, horzLines: { color: css('--grid') } }, rightPriceScale: { borderColor: css('--line') }, timeScale: { borderColor: css('--line'), timeVisible: true, secondsVisible: false } });
    series.current = c.addSeries(CandlestickSeries, { upColor: up, downColor: down, borderVisible: false, wickUpColor: up, wickDownColor: down });
    markerApi.current = createSeriesMarkers(series.current, []);
    chart.current = c;
    return () => { c.remove(); chart.current = null; series.current = null; markerApi.current = null; };
  }, [instrumentId != null]);

  useEffect(() => {
    if (instrumentId == null) return;
    const controller = new AbortController();
    last.current = null; series.current?.setData([]);
    const load = (first: boolean) => {
      if (first) setState(s => ({ ...s, loading: true, error: null }));
      const now = Date.now();
      api<{ candles: number[][] }>(`/api/market/candles?instrument_id=${instrumentId}&size=${size}&from=${now - 4 * 86_400_000}&to=${now}&include_partial=true&oi=false`, { signal: controller.signal })
        .then(r => {
          const bars = r.candles.filter(x => x.length >= 5).sort((a, b) => a[0] - b[0]).map(x => ({ time: x[0], open: x[1] / 100, high: x[2] / 100, low: x[3] / 100, close: x[4] / 100 }));
          series.current?.setData(bars.map(b => ({ ...b, time: toTime(b.time) })));
          last.current = bars.at(-1) ?? null;
          if (first) chart.current?.timeScale().setVisibleLogicalRange({ from: Math.max(0, bars.length - (size === '1m' ? 120 : 75)), to: bars.length + 3 });
          setState({ loading: false, error: null, bars: bars.length });
        })
        .catch(e => { if (!isAbort(e)) setState({ loading: false, error: (e as Error).message, bars: 0 }); });
    };
    load(true);
    const timer = window.setInterval(() => load(false), 60_000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [instrumentId, size]);

  // Forming candle from live ticks.
  useEffect(() => {
    const s = series.current;
    if (!s || !tick || tick.stale || tick.instrumentId !== instrumentId || !last.current) return;
    const t = tick.lastTradeTime ?? tick.receivedAt, p = tick.lastTradePricePaise / 100;
    const start = bucketStart(t, CANDLE_MS[size]);
    if (start < last.current.time) return;
    last.current = start === last.current.time
      ? { ...last.current, high: Math.max(last.current.high, p), low: Math.min(last.current.low, p), close: p }
      : { time: start, open: p, high: p, low: p, close: p };
    s.update({ ...last.current, time: toTime(last.current.time) });
  }, [tick, instrumentId, size]);

  useEffect(() => {
    const s = series.current; if (!s) return;
    for (const l of priceLines.current) s.removePriceLine(l);
    const color = { up: css('--up'), down: css('--down'), grey: css('--text-3'), accent: css('--accent') };
    priceLines.current = lines.map(l => s.createPriceLine({ price: l.price / 100, title: l.title, color: color[l.tone], lineWidth: 1,
      lineStyle: l.dashed ? LineStyle.Dashed : LineStyle.Solid, axisLabelVisible: true }));
  }, [lines, instrumentId, state.bars]);

  // Markers sit on the candle of the chart's size that contains the signal candle.
  useEffect(() => {
    const up = css('--up'), down = css('--down'), grey = css('--text-3');
    markerApi.current?.setMarkers([...markers].sort((a, b) => a.time - b.time).map(m => ({
      time: toTime(bucketStart(m.time, CANDLE_MS[size])), position: m.side === 'BUY' ? 'belowBar' as const : 'aboveBar' as const,
      shape: m.side === 'BUY' ? 'arrowUp' as const : 'arrowDown' as const, color: m.dim ? grey : m.side === 'BUY' ? up : down, text: m.text, size: m.dim ? 0.8 : 1.4
    })));
  }, [markers, size, state.bars]);

  if (instrumentId == null) return <div className="pt-chart pt-empty">{empty}</div>;
  return <div className="pt-chart">
    <div ref={host} className="chart" />
    {(state.loading || state.error || !state.bars) && <div className="chart-overlay"><span>{state.loading ? 'Loading candles…' : state.error ?? 'No candles returned by Sahi.'}</span></div>}
  </div>;
}
