import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isRegularSession, squarify, type AppSettings, type HeatmapColour, type HeatmapSnapshot, type HeatmapStock, type Rect } from '@flow/shared';
import { api } from '../lib/api';
import { compactQty, istDateTime, istTime } from '../lib/format';
import { Segmented, Spinner } from './ui';

const POLL_MS = 5_000;
const STALE_MS = 60_000;
const MODES: Record<string, HeatmapColour> = { '% change': 'PCT_CHANGE', 'Volume vs avg': 'VOLUME_RATIO', 'OI change': 'OI_CHANGE' };
const MODE_LABELS = Object.keys(MODES) as (keyof typeof MODES)[];
const SECTOR_HEADER = 16;

const crore = (rupees: number | null) => (rupees == null ? '—' : `₹${(rupees / 1e7).toLocaleString('en-IN', { maximumFractionDigits: rupees >= 1e9 ? 0 : 1 })} Cr`);
const signedPct = (bp: number | null) => (bp == null ? '—' : `${bp >= 0 ? '+' : ''}${(bp / 100).toFixed(2)}%`);

/**
 * Tile colours from the theme tokens (works in light and dark themes): the token is mixed into the panel
 * background by strength 0..1. Strong tiles get white text for contrast. Missing data is neutral grey.
 */
function tileColour(s: HeatmapStock, mode: HeatmapColour, scales: AppSettings['heatmap']): { background: string; color?: string } {
  const mix = (token: string, strength: number) => {
    const k = Math.min(1, Math.max(0, strength));
    return { background: `color-mix(in srgb, var(${token}) ${Math.round(12 + 78 * k)}%, var(--bg-1))`, color: k > 0.55 ? '#fff' : undefined };
  };
  const none = { background: 'var(--bg-3)' };
  if (mode === 'PCT_CHANGE') {
    if (s.pctBp == null) return none;
    const v = s.pctBp / 100 / scales.pctScale;
    return v >= 0 ? mix('--up', v) : mix('--down', -v);
  }
  if (mode === 'VOLUME_RATIO') {
    if (s.volumeRatio == null) return none;
    // 1× = an average full day. Below average stays faint blue; above it warms to full at 3×.
    return s.volumeRatio < 1 ? mix('--accent', s.volumeRatio * 0.3) : mix('--warn', (s.volumeRatio - 1) / 2);
  }
  if (s.oiChangeBp == null) return none;
  const v = s.oiChangeBp / 100 / scales.oiScale;
  return v >= 0 ? mix('--accent', v) : mix('--warn', -v);
}

function tileValue(s: HeatmapStock, mode: HeatmapColour): string {
  if (mode === 'PCT_CHANGE') return signedPct(s.pctBp);
  if (mode === 'VOLUME_RATIO') return s.volumeRatio == null ? 'n/a' : `${s.volumeRatio.toFixed(2)}×`;
  return s.oiChangeBp == null ? 'n/a' : `OI ${signedPct(s.oiChangeBp)}`;
}

function Legend({ mode, scales }: { mode: HeatmapColour; scales: AppSettings['heatmap'] }) {
  const strong = (token: string) => `color-mix(in srgb, var(${token}) 90%, var(--bg-1))`;
  const faint = (token: string) => `color-mix(in srgb, var(${token}) 12%, var(--bg-1))`;
  const stops = mode === 'PCT_CHANGE'
    ? { from: strong('--down'), mid: 'var(--bg-3)', to: strong('--up'), left: `−${scales.pctScale}%`, centre: '0%', right: `+${scales.pctScale}%` }
    : mode === 'VOLUME_RATIO'
      ? { from: faint('--accent'), mid: faint('--warn'), to: strong('--warn'), left: '0×', centre: '1× (average day)', right: '3×+' }
      : { from: strong('--warn'), mid: 'var(--bg-3)', to: strong('--accent'), left: `OI −${scales.oiScale}%`, centre: '0%', right: `OI +${scales.oiScale}%` };
  return <div className="hm-legend" aria-label="Colour scale">
    <span>{stops.left}</span>
    <i style={{ background: `linear-gradient(90deg, ${stops.from}, ${stops.mid}, ${stops.to})` }} />
    <span>{stops.right}</span>
    <small className="dim">centre: {stops.centre}</small>
  </div>;
}

export function HeatmapView({ onOpen }: { onOpen: (id: number) => void }) {
  const [snap, setSnap] = useState<HeatmapSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [modeLabel, setModeLabel] = useState<keyof typeof MODES>('% change');
  const [sector, setSector] = useState('ALL');
  const mode = MODES[modeLabel];

  useEffect(() => { api<AppSettings>('/api/settings').then(setSettings).catch(() => undefined); }, []);
  useEffect(() => {
    let timer: number | undefined;
    let alive = true;
    const load = () => api<HeatmapSnapshot>('/api/heatmap')
      .then(s => { if (alive) { setSnap(s); setError(null); } })
      .catch(e => { if (alive) setError((e as Error).message); })
      .finally(() => { if (alive) timer = window.setTimeout(load, POLL_MS); });
    void load();
    return () => { alive = false; window.clearTimeout(timer); };
  }, []);

  const boxRef = useRef<HTMLDivElement | null>(null);
  const observer = useRef<ResizeObserver | null>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const attachBox = useCallback((el: HTMLDivElement | null) => {
    observer.current?.disconnect();
    boxRef.current = el;
    if (!el) return;
    const measure = () => setBox({ w: el.clientWidth, h: el.clientHeight });
    observer.current = new ResizeObserver(measure);
    observer.current.observe(el);
    measure();
  }, []);
  useEffect(() => () => observer.current?.disconnect(), []);

  const scales = settings?.heatmap ?? { volumeAvgDays: 20, pctScale: 3, oiScale: 10 };
  const sectors = useMemo(() => [...new Set((snap?.stocks ?? []).map(s => s.sector ?? 'Sector not available'))].sort(), [snap]);

  // Sectors first (area = sector traded value), then stocks inside each sector, below a header strip.
  const layout = useMemo(() => {
    const stocks = (snap?.stocks ?? []).filter(s => s.tradedValue != null && s.tradedValue > 0)
      .filter(s => sector === 'ALL' || (s.sector ?? 'Sector not available') === sector);
    const groups = new Map<string, HeatmapStock[]>();
    for (const s of stocks) { const k = s.sector ?? 'Sector not available'; groups.set(k, [...(groups.get(k) ?? []), s]); }
    const names = [...groups.keys()];
    const totals = names.map(n => groups.get(n)!.reduce((sum, s) => sum + s.tradedValue!, 0));
    const sectorRects = squarify(totals, { x: 0, y: 0, w: box.w, h: box.h });
    return names.map((name, i) => {
      const r = sectorRects[i];
      const header = r.h > 48 && r.w > 60 ? SECTOR_HEADER : 0;
      const inner: Rect = { x: r.x + 1, y: r.y + header + 1, w: Math.max(0, r.w - 2), h: Math.max(0, r.h - header - 2) };
      const list = groups.get(name)!;
      const rects = squarify(list.map(s => s.tradedValue!), inner);
      return { name, rect: r, header, total: totals[i], tiles: list.map((s, k) => ({ s, r: rects[k] })) };
    });
  }, [snap, sector, box]);

  const excluded = (snap?.stocks ?? []).filter(s => s.tradedValue == null || s.tradedValue <= 0).length;
  const now = Date.now();
  const marketOpen = isRegularSession(now);
  const stale = marketOpen && (snap?.lastTradeAt == null || now - snap.lastTradeAt > STALE_MS);
  const va = snap?.volumeAverage;

  if (!snap && !error) return <div className="center pad"><Spinner /></div>;

  return <div className="hm">
    <div className="mf-bar">
      <div className="mf-group">
        <Segmented label="Colour" options={MODE_LABELS} value={modeLabel} onChange={setModeLabel} />
        <select value={sector} onChange={e => setSector(e.target.value)} aria-label="Sector">
          <option value="ALL">All sectors</option>
          {sectors.map(s => <option key={s} value={s}>{s}</option>)}
        </select>
      </div>
      <Legend mode={mode} scales={scales} />
      <div className="mf-group dim hm-asof">
        {snap?.lastTradeAt ? <>Last trade <b className="num">{istTime(snap.lastTradeAt)}</b> IST</> : 'Loading latest values from Sahi…'}
      </div>
    </div>

    {error && <div className="banner warn" role="status">Could not load the heatmap ({error}). Retrying every 5 s…</div>}
    {stale && <div className="banner warn" role="status">No new trades for over a minute — values may be stale.</div>}
    {!marketOpen && snap?.lastTradeAt && <div className="banner info">Market closed — values from the session of {snap.tradeDate} (last trade {istDateTime(snap.lastTradeAt)} IST).</div>}
    {mode === 'VOLUME_RATIO' && va && (va.running || va.ready < va.total) && <div className="banner info">
      Computing {va.days}-day average volume from Sahi daily candles… {va.ready}/{va.total} stocks (paced to Sahi's rate limit). Stocks without it show “n/a”.
    </div>}
    {mode === 'VOLUME_RATIO' && va?.error && <div className="banner warn">Average volume stopped: {va.error}</div>}

    {snap && !snap.lastTradeAt && !error && <div className="banner info" role="status">Waiting for the first quotes from Sahi (a few seconds after the server starts)…</div>}
    <div className="hm-box" ref={attachBox} role="group" aria-label="Market heatmap by sector">
      {layout.map(g => <div key={g.name} className="hm-sector" style={{ left: g.rect.x, top: g.rect.y, width: g.rect.w, height: g.rect.h }}>
        {g.header > 0 && <div className="hm-sector-name" title={`${g.name} · traded value ${crore(g.total)}`}>{g.name} <span className="dim">{crore(g.total)}</span></div>}
      </div>)}
      {layout.flatMap(g => g.tiles.map(({ s, r }) => {
        const big = r.w > 46 && r.h > 26;
        return <button key={s.id} className="hm-tile" onClick={() => onOpen(s.id)}
          style={{ left: r.x, top: r.y, width: r.w, height: r.h, ...tileColour(s, mode, scales) }}
          title={`${s.symbol} · ${s.sector ?? 'Sector not available'}\n% change ${signedPct(s.pctBp)}\nTraded value ${crore(s.tradedValue)}\nVolume ${compactQty(s.volume)} · ${scales.volumeAvgDays}-day avg ${compactQty(s.avgVolume)}${s.volumeRatio != null ? ` (${s.volumeRatio.toFixed(2)}×)` : ''}\nFutures OI change ${signedPct(s.oiChangeBp)}\nClick to open the chart`}
          aria-label={`${s.symbol} ${tileValue(s, mode)}`}>
          {big && <><b>{s.symbol}</b><span className="num">{tileValue(s, mode)}</span></>}
        </button>;
      }))}
    </div>

    <p className="fine">
      Box size = traded value today (volume × day VWAP from Sahi); market cap is not available from Sahi.
      {' '}Volume vs avg = today's volume so far ÷ average daily volume of the last {scales.volumeAvgDays} completed sessions (during the session a ratio below 1× is normal).
      {' '}OI change = near-month future's open interest vs previous day.
      {excluded > 0 && <> {excluded} stock{excluded === 1 ? '' : 's'} without traded value today {excluded === 1 ? 'is' : 'are'} not shown.</>}
      {' '}Sectors: NSE Nifty 500 list. Updated every 5 s.
    </p>
  </div>;
}
