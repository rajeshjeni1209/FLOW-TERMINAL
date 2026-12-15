import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  OI_BUILDUPS, OI_LABELS, advanceDecline, isRegularSession, istDayKey, istTimeOnDay, rankOrder,
  type AppSettings, type MarketFlowDay, type MarketFlowFrame, type MarketFlowStatus, type OiCode
} from '@flow/shared';
import { api, isAbort } from '../lib/api';
import { istDateTime, istTime } from '../lib/format';
import { Badge, Empty, Spinner } from './ui';

type LiveFlow = { frame: MarketFlowFrame; lastTradeAt: number | null } | null;

const SPEEDS = [1, 2, 5, 10, 30] as const;
/** Phone layout (same breakpoint as terminal.css): the flow chart is a fixed-height block above the tiles, without strip / curves. */
const PHONE_QUERY = '(max-width: 760px)';
const PHONE_CHART_H = 360;
const STALE_MS = 60_000;
const OI_TONE: Record<OiCode, string> = { 0: 'up', 1: 'up', 2: 'down', 3: 'down', 4: 'flat' };
const OI_SHORT: Record<OiCode, string> = { 0: 'Long build-up', 1: 'Short covering', 2: 'Short build-up', 3: 'Long unwinding', 4: 'Neutral' };
/** Compact tiles (short screens) show these; the legend below the chart spells them out. */
const OI_ABBR: Record<OiCode, string> = { 0: 'LB', 1: 'SC', 2: 'SB', 3: 'LU', 4: 'N' };

const pctText = (bp: number | null | undefined) => (bp == null ? '—' : `${bp >= 0 ? '+' : ''}${(bp / 100).toFixed(2)}%`);

function cssVar(el: Element, name: string, fallback: string) {
  return getComputedStyle(el).getPropertyValue(name).trim() || fallback;
}

/** Mini % change line for a tile, from that stock's own frames (no smoothing). */
function Spark({ values, tone }: { values: (number | null)[]; tone: 'up' | 'down' }) {
  const pts = values.map((v, i) => [i, v] as const).filter((p): p is readonly [number, number] => p[1] != null);
  if (pts.length < 2) return <svg className="mf-spark" viewBox="0 0 60 20" aria-hidden="true" />;
  const min = Math.min(0, ...pts.map(p => p[1])), max = Math.max(0, ...pts.map(p => p[1]));
  const span = max - min || 1, last = values.length - 1 || 1;
  const d = pts.map(([i, v], k) => `${k ? 'L' : 'M'}${(i / last * 60).toFixed(1)},${(18 - (v - min) / span * 16).toFixed(1)}`).join('');
  const zero = (18 - (0 - min) / span * 16).toFixed(1);
  return <svg className={`mf-spark ${tone}`} viewBox="0 0 60 20" preserveAspectRatio="none" aria-hidden="true">
    <line x1="0" x2="60" y1={zero} y2={zero} className="mf-spark-zero" /><path d={d} />
  </svg>;
}

export function MarketFlowView({ live, onOpen, notify }: { live: LiveFlow; onOpen: (id: number) => void; notify: (msg: string) => void }) {
  const [days, setDays] = useState<string[]>([]);
  const [date, setDate] = useState<string>(() => istDayKey(Date.now()));
  const [day, setDay] = useState<MarketFlowDay | null>(null);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState<MarketFlowStatus | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [following, setFollowing] = useState(true);   // "Live": stick to the newest minute
  const [cursor, setCursor] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<typeof SPEEDS[number]>(5);
  const [sector, setSector] = useState('ALL');
  const [search, setSearch] = useState('');
  const [hover, setHover] = useState<number | null>(null);

  const today = istDayKey(Date.now());
  const isToday = date === today;

  useEffect(() => { api<AppSettings>('/api/settings').then(setSettings).catch(() => undefined); }, []);
  useEffect(() => {
    const load = () => api<MarketFlowStatus>('/api/marketflow/status').then(setStatus).catch(() => undefined);
    void load();
    const t = window.setInterval(load, 10_000);
    return () => window.clearInterval(t);
  }, []);
  useEffect(() => {
    api<string[]>('/api/marketflow/days').then(list => {
      setDays(list);
      // Weekend/holiday or before the first snapshot: open the latest stored day instead of an empty today.
      if (!list.includes(today) && list.length) setDate(d => (d === today ? list[0] : d));
    }).catch(() => undefined);
  }, [today]);

  // Stored frames for the day; today is re-read every minute to pick up new snapshots / backfill.
  // A failed load (e.g. the local server restarting) is shown as such and retried after 5 s — never as "no data".
  const [loadError, setLoadError] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    let retry: number | undefined;
    const load = () => api<MarketFlowDay>(`/api/marketflow/day?date=${date}`, { signal: controller.signal })
      .then(d => { setDay(d); setLoadError(null); setLoading(false); })
      .catch(e => {
        if (isAbort(e)) return;
        setLoadError((e as Error).message);
        setLoading(false);
        window.clearTimeout(retry);
        retry = window.setTimeout(load, 5_000);
      });
    setLoading(true);
    setDay(d => (d?.date === date ? d : null));
    void load();
    const t = isToday ? window.setInterval(load, 60_000) : undefined;
    return () => { controller.abort(); window.clearInterval(t); window.clearTimeout(retry); };
  }, [date, isToday]);

  // Frames = stored minutes + the newest live frame (provisional, not yet stored) when viewing today.
  const frames = useMemo((): MarketFlowFrame[] => {
    const stored = day?.frames ?? [];
    if (!isToday || !live?.frame || !day) return stored;
    const last = stored.at(-1);
    if (last && live.frame.t <= last.t) return stored;
    // The live frame is indexed like the server's current universe, which is also the head of the day's universe.
    const pad = day.universe.length - live.frame.pct.length;
    if (pad < 0) return stored;
    const nulls = (): null[] => Array.from({ length: pad }, () => null);
    return [...stored, { t: live.frame.t, pct: [...live.frame.pct, ...nulls()], oi: [...live.frame.oi, ...nulls()] }];
  }, [day, live, isToday]);

  const lastIndex = Math.max(0, frames.length - 1);
  const index = following ? lastIndex : Math.min(cursor, lastIndex);
  const frame = frames[index];

  // Playback: advance `speed` minutes per second.
  useEffect(() => {
    if (!playing) return;
    const t = window.setInterval(() => {
      setCursor(c => {
        const next = c + 1;
        if (next >= lastIndex) { setPlaying(false); return lastIndex; }
        return next;
      });
    }, 1000 / speed);
    return () => window.clearInterval(t);
  }, [playing, speed, lastIndex]);

  const universe = day?.universe ?? [];
  const sectors = useMemo(() => [...new Set(universe.map(u => u.sector).filter((s): s is string => !!s))].sort(), [universe]);
  const include = useCallback((i: number) => sector === 'ALL' || (sector === 'NA' ? !universe[i]?.sector : universe[i]?.sector === sector), [sector, universe]);
  const query = search.trim().toUpperCase();
  const matches = useMemo(() => new Set(query ? universe.map((u, i) => (u.symbol.includes(query) ? i : -1)).filter(i => i >= 0) : []), [query, universe]);

  const topN = settings?.marketFlow.topN ?? 20;
  const unchangedBp = (settings?.marketFlow.unchangedPct ?? 0) * 100;
  const order = useMemo(() => (frame ? rankOrder(frame.pct, include) : []), [frame, include]);
  const ad = useMemo(() => (frame ? advanceDecline(frame.pct.filter((_, i) => include(i)), unchangedBp) : null), [frame, include, unchangedBp]);
  const gainers = order.slice(0, topN).filter(i => (frame?.pct[i] ?? 0) > 0);
  // Losers mirror the strip (worst at the bottom) so the curves fan out without crossing; #1 is still the worst.
  const losers = order.slice(-topN).filter(i => (frame?.pct[i] ?? 0) < 0);

  // Freshness: today's live data must keep moving during market hours.
  const now = Date.now();
  const lastTradeAt = live?.lastTradeAt ?? status?.lastTradeAt ?? null;
  const marketOpen = isRegularSession(now);
  const stale = isToday && marketOpen && (lastTradeAt == null || now - lastTradeAt > STALE_MS);

  /* ───── Canvas: flow lines (left), ranked strip, and curves to the tiles ───── */
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const tilesRef = useRef<HTMLDivElement>(null);
  const tileEls = useRef(new Map<number, HTMLElement>());
  const [size, setSize] = useState({ w: 0, h: 0, narrow: false });
  const observer = useRef<ResizeObserver | null>(null);

  // The chart area mounts only once data has loaded, so observe it through a callback ref.
  const attachWrap = useCallback((el: HTMLDivElement | null) => {
    observer.current?.disconnect();
    wrapRef.current = el;
    if (!el) return;
    const measure = () => {
      const narrow = window.matchMedia(PHONE_QUERY).matches;
      setSize({ w: el.clientWidth, h: narrow ? PHONE_CHART_H : el.clientHeight, narrow });
    };
    observer.current = new ResizeObserver(measure);
    observer.current.observe(el);
    measure();
  }, []);
  useEffect(() => () => observer.current?.disconnect(), []);

  // Rank of every included stock in every frame up to the cursor (rank 0 = best).
  const rankSeries = useMemo(() => {
    const out: { ranks: Int16Array; n: number; adv: number; t: number }[] = [];
    for (let f = 0; f <= index && f < frames.length; f++) {
      const fr = frames[f];
      const o = rankOrder(fr.pct, include);
      const ranks = new Int16Array(fr.pct.length).fill(-1);
      o.forEach((stock, r) => { ranks[stock] = r; });
      out.push({ ranks, n: o.length, adv: advanceDecline(o.map(i => fr.pct[i]), unchangedBp).advances, t: fr.t });
    }
    return out;
  }, [frames, index, include, unchangedBp]);

  useEffect(() => {
    const canvas = canvasRef.current, wrap = wrapRef.current;
    if (!canvas || !wrap || !size.w || !size.h) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(size.w * dpr); canvas.height = Math.round(size.h * dpr);
    canvas.style.width = `${size.w}px`; canvas.style.height = `${size.h}px`;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size.w, size.h);
    const up = cssVar(wrap, '--up', '#2fbf8a'), down = cssVar(wrap, '--down', '#f0616d'), text = cssVar(wrap, '--text', '#e6ebf2');
    const dim = cssVar(wrap, '--text-3', '#6d7888'), grid = cssVar(wrap, '--grid', '#131a24');

    const narrow = size.narrow;
    const stripW = narrow ? 0 : 14, curveW = narrow ? 0 : Math.min(110, size.w * 0.1);
    const tilesLeft = tilesRef.current && !narrow ? tilesRef.current.getBoundingClientRect().left - wrap.getBoundingClientRect().left : size.w;
    const flowW = Math.max(120, tilesLeft - stripW - curveW - 8);
    const top = 18, bottom = size.h - 20, plotH = bottom - top;
    const open = istTimeOnDay(frames[0]?.t ?? Date.now(), '09:15'), close = istTimeOnDay(frames[0]?.t ?? Date.now(), '15:30');
    const x = (t: number) => ((t - open) / (close - open)) * flowW;
    const last = rankSeries.at(-1);
    if (!last || !frame) return;
    const yOf = (rank: number, n: number) => top + ((rank + 0.5) / Math.max(1, n)) * plotH;

    // Time grid
    ctx.font = '10px ui-monospace, Consolas, monospace';
    ctx.fillStyle = dim; ctx.strokeStyle = grid; ctx.lineWidth = 1;
    for (let h = 10; h <= 15; h++) {
      const gx = x(istTimeOnDay(open, `${h}:00`));
      ctx.beginPath(); ctx.moveTo(gx, top); ctx.lineTo(gx, bottom); ctx.stroke();
      ctx.fillText(`${h}:00`, gx - 14, size.h - 6);
    }
    ctx.fillText('09:15', 0, size.h - 6);
    ctx.fillText('Best % change ↑', 2, 11);

    // One line per stock: its rank through the day. Colour = advancing/declining now.
    const drawLine = (stock: number, color: string, width: number, alpha: number) => {
      ctx.globalAlpha = alpha; ctx.strokeStyle = color; ctx.lineWidth = width;
      ctx.beginPath();
      let pen = false;
      for (const s of rankSeries) {
        const r = s.ranks[stock];
        if (r < 0) { pen = false; continue; }
        const px = x(s.t), py = yOf(r, s.n);
        if (pen) ctx.lineTo(px, py); else { ctx.moveTo(px, py); pen = true; }
      }
      ctx.stroke();
    };
    const highlighted = new Set<number>([...matches, ...(hover != null ? [hover] : [])]);
    for (const stock of order) {
      if (highlighted.has(stock)) continue;
      const p = frame.pct[stock] ?? 0;
      drawLine(stock, p > unchangedBp ? up : p < -unchangedBp ? down : dim, 1, highlighted.size ? 0.12 : 0.32);
    }
    // Text-coloured line: the advance/decline split (how many stocks are up) through the day.
    ctx.globalAlpha = 0.9; ctx.strokeStyle = text; ctx.lineWidth = 1.6;
    ctx.beginPath();
    rankSeries.forEach((s, k) => { const py = top + (s.adv / Math.max(1, s.n)) * plotH; if (k) ctx.lineTo(x(s.t), py); else ctx.moveTo(x(s.t), py); });
    ctx.stroke();
    for (const stock of highlighted) if (last.ranks[stock] >= 0) drawLine(stock, (frame.pct[stock] ?? 0) >= 0 ? up : down, 2.2, 1);
    ctx.globalAlpha = 1;

    if (narrow) return;
    // Ranked strip: every stock at the cursor, best at top.
    const sx = flowW + 4;
    const maxAbs = Math.max(100, ...order.map(i => Math.abs(frame.pct[i] ?? 0)));
    order.forEach((stock, r) => {
      const p = frame.pct[stock] ?? 0;
      ctx.globalAlpha = 0.25 + 0.75 * Math.min(1, Math.abs(p) / maxAbs);
      ctx.fillStyle = p > unchangedBp ? up : p < -unchangedBp ? down : dim;
      const y0 = top + (r / order.length) * plotH;
      ctx.fillRect(sx, y0, stripW, Math.max(1, plotH / order.length - 0.3));
    });
    ctx.globalAlpha = 1;
    // A/D marker on the strip
    ctx.strokeStyle = text; ctx.lineWidth = 1.6;
    const adY = top + (last.adv / Math.max(1, last.n)) * plotH;
    ctx.beginPath(); ctx.moveTo(sx - 4, adY); ctx.lineTo(sx + stripW + 4, adY); ctx.stroke();

    // Curves from strip position to each tile.
    const wrapTop = wrap.getBoundingClientRect().top;
    const fromX = sx + stripW, toX = tilesLeft;
    for (const [stock, el] of tileEls.current) {
      const r = last.ranks[stock];
      if (r < 0) continue;
      const rect = el.getBoundingClientRect();
      const y0 = yOf(r, last.n), y1 = rect.top - wrapTop + rect.height / 2;
      const p = frame.pct[stock] ?? 0;
      ctx.strokeStyle = p >= 0 ? up : down;
      ctx.globalAlpha = highlighted.size && !highlighted.has(stock) ? 0.15 : 0.55;
      ctx.lineWidth = highlighted.has(stock) ? 2 : 1;
      ctx.beginPath(); ctx.moveTo(fromX, y0);
      ctx.bezierCurveTo(fromX + (toX - fromX) * 0.5, y0, fromX + (toX - fromX) * 0.5, y1, toX, y1);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }, [size, rankSeries, frame, order, matches, hover, frames, unchangedBp, gainers.length, losers.length]);

  const series = useCallback((stock: number) => frames.slice(0, index + 1).map(f => f.pct[stock]), [frames, index]);

  const tile = (stock: number, rank: number) => {
    const u = universe[stock];
    const p = frame?.pct[stock] ?? null;
    const oi = frame?.oi[stock] ?? null;
    return <button key={stock} ref={el => { if (el) tileEls.current.set(stock, el); else tileEls.current.delete(stock); }}
      className={`mf-tile ${matches.has(stock) ? 'hit' : ''}`} onClick={() => onOpen(u.id)}
      onMouseEnter={() => setHover(stock)} onMouseLeave={() => setHover(h => (h === stock ? null : h))}
      title={`${u.symbol} · ${u.sector ?? 'Sector not available'} — open chart`}>
      <span className="mf-rank">{rank}</span>
      <b>{u.symbol}</b>
      <span className={`num ${(p ?? 0) >= 0 ? 'up' : 'down'}`}>{pctText(p)}</span>
      <Spark values={series(stock)} tone={(p ?? 0) >= 0 ? 'up' : 'down'} />
      <span className={`mf-oi ${oi == null ? 'flat' : OI_TONE[oi]}`} title={oi == null ? 'Futures OI not available' : OI_LABELS[OI_BUILDUPS[oi]]}>
        <span className="full">{oi == null ? 'OI not available' : OI_SHORT[oi]}</span><span className="abbr">{oi == null ? 'n/a' : OI_ABBR[oi]}</span>
      </span>
    </button>;
  };

  if (loading && !day) return <div className="center pad"><Spinner /></div>;

  return <div className="mf">
    <div className="mf-bar">
      <div className="mf-group">
        <button className={following ? 'on live-btn' : 'live-btn'} onClick={() => { setDate(today); setFollowing(true); setPlaying(false); }} title="Jump to the newest minute and follow it">● Live</button>
        <button onClick={() => { if (following) { setFollowing(false); setCursor(0); } setPlaying(p => !p); }} disabled={frames.length < 2} aria-label={playing ? 'Pause' : 'Play'}>{playing ? '❚❚ Pause' : '▶ Play'}</button>
        <select value={speed} onChange={e => setSpeed(Number(e.target.value) as typeof SPEEDS[number])} aria-label="Replay speed">
          {SPEEDS.map(s => <option key={s} value={s}>{s} min/s</option>)}
        </select>
        <input type="range" className="mf-slider" min={0} max={lastIndex} value={index} disabled={frames.length < 2} aria-label="Time"
          onChange={e => { setFollowing(false); setPlaying(false); setCursor(Number(e.target.value)); }} />
        <span className="num mf-time">{frame ? istTime(frame.t + 60_000).slice(0, 5) : '—'} IST</span>
      </div>
      <div className="mf-group">
        <select value={date} onChange={e => { setDate(e.target.value); setFollowing(e.target.value === today); setPlaying(false); }} aria-label="Day">
          {[...new Set([today, ...days])].map(d => <option key={d} value={d}>{d === today ? `Today (${d})` : d}</option>)}
        </select>
        <select value={sector} onChange={e => setSector(e.target.value)} aria-label="Sector">
          <option value="ALL">All sectors</option>
          {sectors.map(s => <option key={s} value={s}>{s}</option>)}
          {status?.sectorsMissing.length ? <option value="NA">Sector not available ({status.sectorsMissing.length})</option> : null}
        </select>
        <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Find symbol" aria-label="Find symbol" className="mf-search" />
      </div>
      <div className="mf-group mf-ad">
        <span className="up">Adv <b className="num">{ad?.advances ?? '—'}</b></span>
        <span className="down">Dec <b className="num">{ad?.declines ?? '—'}</b></span>
        <span className="dim">Unch <b className="num">{ad?.unchanged ?? '—'}</b></span>
        <span>A/D <b className="num">{ad?.ratio == null ? '—' : ad.ratio.toFixed(2)}</b></span>
      </div>
    </div>

    {stale && <div className="banner warn" role="status">No new trades in the F&O universe for over a minute{lastTradeAt ? ` (last ${istTime(lastTradeAt)} IST)` : ''} — data may be stale.</div>}
    {isToday && !marketOpen && frames.length > 0 && <div className="banner info">Market closed — showing today's stored session.</div>}
    {status?.backfill.running && isToday && <div className="banner info">Filling today's earlier minutes from Sahi 1-minute candles… {status.backfill.done}/{status.backfill.total} stocks (paced to Sahi's rate limit).</div>}
    {status?.backfill.error && isToday && <div className="banner warn">Backfill stopped: {status.backfill.error}</div>}

    {loadError && <div className="banner warn" role="status">Could not load Market Flow data ({loadError}). Retrying every 5 s…</div>}
    {!frames.length ? (loadError && !day ? null : <Empty>No Market Flow data for {date} yet. {isToday ? 'Snapshots start at 09:15 IST; earlier minutes are filled from Sahi candles.' : ''}</Empty>) :
      <div className="mf-main" ref={attachWrap}>
        <canvas ref={canvasRef} className="mf-canvas" aria-label="Rank of every F&O stock by % change through the day" />
        <div className="mf-tiles" ref={tilesRef}>
          <h4 className="up">Top {topN} gainers</h4>
          <div className="mf-tile-grid">{gainers.map((s, k) => tile(s, k + 1))}</div>
          <h4 className="down">Top {topN} losers</h4>
          <div className="mf-tile-grid">{losers.map((s, k) => tile(s, losers.length - k))}</div>
        </div>
      </div>}

    <p className="fine">
      Universe: {status?.universeSize ?? universe.length} NSE F&O stocks from the Sahi scrip master. Lines = each stock's rank by % change vs previous close
      (<span className="up">green</span> advancing, <span className="down">red</span> declining, thick dark line = advance/decline split).
      OI label from the near-month future: price ↑ OI ↑ long build-up (LB) · price ↑ OI ↓ short covering (SC) · price ↓ OI ↑ short build-up (SB) · price ↓ OI ↓ long unwinding (LU).
      {day && <> Stored rows: {day.sources.live.toLocaleString('en-IN')} live, {day.sources.backfill.toLocaleString('en-IN')} from Sahi 1-minute candles.</>}
      {' '}Sectors: {status?.sectorsSource ?? <Badge kind="warn">Not available</Badge>}{status?.sectorsFetchedAt ? ` (${istDateTime(status.sectorsFetchedAt)})` : ''}.
    </p>
  </div>;
}
