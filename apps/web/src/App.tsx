import { useCallback, useEffect, useMemo, useState } from 'react';
import { isTickStale, type Candle, type CandleSize, type InstrumentSummary, type LevelsResponse, type MarketQuote, type OrderBlockResponse, type StreamMode } from '@flow/shared';
import { api, isAbort } from './lib/api';
import { candleQuery, rangesFor, type Range } from './lib/market';
import { istDateTime } from './lib/format';
import { useGateway } from './hooks/useGateway';
import { useNow } from './hooks/useNow';
import { useNotices } from './hooks/useNotices';
import { SideNav, TopBar, VIEWS, type View } from './components/TopBar';
import { SearchBox } from './components/SearchBox';
import { WatchlistRail, type Watchlist } from './components/WatchlistRail';
import { InstrumentHeader } from './components/InstrumentHeader';
import { PriceChart } from './components/PriceChart';
import { DepthPanel, OrderFlowPanel } from './components/MarketDepth';
import { OptionChainView } from './components/OptionChainView';
import { StrategyView } from './components/StrategyView';
import { PaperView } from './components/PaperView';
import { MarketFlowView } from './components/MarketFlowView';
import { HeatmapView } from './components/HeatmapView';
import { OrderBlockPanel } from './components/OrderBlockPanel';
import { LevelsPanel } from './components/LevelsPanel';
import { TimeMachinePanel } from './components/TimeMachinePanel';
import { PracticeView } from './components/PracticeView';
import { OrderFlowView } from './components/OrderFlowView';
import { AutoTradeView } from './components/AutoTradeView';
import { OptionSellingView } from './components/OptionSellingView';
import { ResearchView } from './components/ResearchView';
import { PaperTerminal } from './components/PaperTerminal';
import { Empty } from './components/ui';

type Health = { credentialsConfigured: boolean; scripMasterImportedAt: number | null };

const stored = <T,>(key: string, fallback: T): T => {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) as T : fallback; } catch { return fallback; }
};
const store = (key: string, value: unknown) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage unavailable */ } };

const MAX_STREAM_IDS = 100;

/** Resolves a view name (case-insensitive) including renamed ones: Terminal → Chart, Paper → the paper tab last used. */
function toView(name: string | null | undefined): View | null {
  const n = name?.toLowerCase();
  if (!n) return null;
  if (n === 'terminal') return 'Chart';
  if (n === 'paper') return stored<string>('flow.paperMode', 'Replay practice') === 'Live paper' ? 'Live Paper' : 'Replay Practice';
  return VIEWS.find(v => v.toLowerCase() === n) ?? null;
}

export default function App() {
  const gateway = useGateway();
  const now = useNow(1000);
  const { notices, notify, dismiss } = useNotices();

  // A ?view= deep link wins immediately (not only once the live connection is up). Old names map to their successors;
  // unknown stored values fall back to Market Flow.
  const [view, setView] = useState<View>(() => {
    const linked = new URLSearchParams(location.search).get('view');
    return toView(linked) ?? toView(stored<string>('flow.view', 'Market Flow')) ?? 'Market Flow';
  });
  const [selected, setSelected] = useState<InstrumentSummary | null>(null);
  const [mode, setMode] = useState<StreamMode>(() => stored<StreamMode>('flow.mode', 'QUOTE'));
  const [size, setSize] = useState<CandleSize>(() => stored<CandleSize>('flow.size', '1d'));
  const [range, setRange] = useState<Range>(() => stored<Range>('flow.range', '1Y'));
  const [candles, setCandles] = useState<Candle[]>([]);
  const [candleState, setCandleState] = useState<{ loading: boolean; error: string | null }>({ loading: false, error: null });
  const [reloadKey, setReloadKey] = useState(0);
  const [watchlists, setWatchlists] = useState<Watchlist[]>([]);
  const [activeList, setActiveList] = useState<number | null>(() => stored<number | null>('flow.watchlist', null));
  const [positionIds, setPositionIds] = useState<number[]>([]);
  const [extraIds, setExtraIds] = useState<number[]>([]);
  const [health, setHealth] = useState<Health | null>(null);

  useEffect(() => store('flow.view', view), [view]);
  useEffect(() => store('flow.mode', mode), [mode]);
  useEffect(() => store('flow.size', size), [size]);
  useEffect(() => store('flow.range', range), [range]);
  useEffect(() => store('flow.watchlist', activeList), [activeList]);
  useEffect(() => store('flow.selected', selected?.id ?? null), [selected]);

  // Health + restore last instrument whenever the server (re)connects.
  useEffect(() => {
    if (gateway.link !== 'open') return;
    api<Health>('/api/health').then(setHealth).catch(() => setHealth(null));
    // Deep link (?i=<instrumentId>&view=Options) wins over the last-used instrument.
    const params = new URLSearchParams(location.search);
    const linkedView = toView(params.get('view'));
    if (linkedView) setView(linkedView);
    const lastId = Number(params.get('i') ?? stored<number | null>('flow.selected', null) ?? NaN);
    if (Number.isSafeInteger(lastId) && !selected) api<InstrumentSummary>(`/api/instruments/${lastId}`).then(setSelected).catch(() => undefined);
  }, [gateway.link]);

  const refreshWatchlists = useCallback(async () => {
    try {
      const lists = await api<Watchlist[]>('/api/watchlists');
      setWatchlists(lists);
      setActiveList(current => lists.some(l => l.id === current) ? current : lists[0]?.id ?? null);
    } catch (e) { notify((e as Error).message); }
  }, [notify]);
  useEffect(() => { if (gateway.link === 'open') void refreshWatchlists(); }, [gateway.link, refreshWatchlists]);

  // One stream subscription covering the selection, the active watchlist and open paper positions.
  const activeWatchlist = watchlists.find(w => w.id === activeList) ?? null;
  const streamIds = useMemo(() => [...new Set([
    ...(selected ? [selected.id] : []), ...extraIds, ...(activeWatchlist?.instruments.map(i => i.id) ?? []), ...positionIds
  ])].slice(0, MAX_STREAM_IDS), [selected, activeWatchlist, positionIds, extraIds]);
  const streamKey = streamIds.join(',');
  useEffect(() => {
    if (!streamIds.length || gateway.link !== 'open') return;
    const timer = window.setTimeout(() => {
      api('/api/subscriptions', { body: { ids: streamIds, mode } }).catch(e => notify((e as Error).message));
    }, 250);
    return () => window.clearTimeout(timer);
  }, [streamKey, mode, gateway.link]);

  // REST quote so the screen shows real data outside market hours. Seeded as stale; replaced by the first live tick.
  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    api<Record<string, MarketQuote>>(`/api/market/quotes?i=${selected.id}`, { signal: controller.signal })
      .then(quotes => {
        const quote = quotes[selected.id];
        if (quote) gateway.seed({ instrumentId: selected.id, exchangeSegment: 0, instrumentType: 0, lastTradePricePaise: quote.lastTradePrice, lastTradeTime: quote.lastTradeTime, receivedAt: Date.now(), stale: true, quote });
      })
      .catch(e => { if (!isAbort(e)) notify((e as Error).message); });
    return () => controller.abort();
  }, [selected?.id]);

  // Candles auto-load on instrument / timeframe / range change.
  const effectiveRange = rangesFor(size).includes(range) ? range : rangesFor(size).at(-1)!;
  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    setCandleState({ loading: true, error: null });
    api<{ candles: number[][] }>(candleQuery(selected.id, size, effectiveRange), { signal: controller.signal })
      .then(payload => {
        setCandles(payload.candles.map(r => ({ timestamp: r[0], open: r[1], high: r[2], low: r[3], close: r[4], volume: r[5], openInterest: r[6] })));
        setCandleState({ loading: false, error: null });
      })
      .catch(e => { if (!isAbort(e)) { setCandles([]); setCandleState({ loading: false, error: (e as Error).message }); } });
    return () => controller.abort();
  }, [selected?.id, size, effectiveRange, reloadKey]);

  // Order blocks for the chart's timeframe and the higher ones (server: closed candles only). Refreshed each minute.
  const [structure, setStructure] = useState<OrderBlockResponse | null>(null);
  const [structureError, setStructureError] = useState<string | null>(null);
  useEffect(() => {
    if (!selected || view !== 'Chart') return;
    const controller = new AbortController();
    setStructure(null);
    const load = () => api<OrderBlockResponse>(`/api/analysis/orderblocks?instrument_id=${selected.id}&size=${size}`, { signal: controller.signal })
      .then(r => { setStructure(r); setStructureError(null); })
      .catch(e => { if (!isAbort(e)) setStructureError((e as Error).message); });
    void load();
    const timer = window.setInterval(load, 60_000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [selected?.id, size, view, reloadKey]);

  // Support / resistance levels and level events (closed 5-minute candles), refreshed each minute on the Chart view.
  const [levels, setLevels] = useState<LevelsResponse | null>(null);
  const [levelsError, setLevelsError] = useState<string | null>(null);
  useEffect(() => {
    if (!selected || view !== 'Chart') return;
    const controller = new AbortController();
    setLevels(null);
    const load = () => api<LevelsResponse>(`/api/analysis/levels?instrument_id=${selected.id}`, { signal: controller.signal })
      .then(r => { setLevels(r); setLevelsError(null); })
      .catch(e => { if (!isAbort(e)) setLevelsError((e as Error).message); });
    void load();
    const timer = window.setInterval(load, 60_000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [selected?.id, view, reloadKey]);

  // Chart and Order Flow show the order book, so they switch the stream to DEPTH when an instrument is opened there.
  useEffect(() => { if ((view === 'Chart' || view === 'Order Flow') && selected) setMode(m => (m === 'DEPTH' ? m : 'DEPTH')); }, [view, selected?.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey) return;
      const index = Number(e.key) - 1;
      if (VIEWS[index]) { e.preventDefault(); setView(VIEWS[index]); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const select = useCallback((i: InstrumentSummary) => { setSelected(i); setCandles([]); }, []);
  const openById = useCallback((id: number) => {
    api<InstrumentSummary>(`/api/instruments/${id}`).then(i => { select(i); setView('Chart'); }).catch(e => notify((e as Error).message));
  }, [notify, select]);
  const onStreamIds = useCallback((ids: number[]) => setExtraIds(prev => prev.join() === ids.join() ? prev : ids), []);
  const onPositions = useCallback((ids: number[]) => setPositionIds(prev => prev.join() === ids.join() ? prev : ids), []);

  const mutateList = async (task: () => Promise<unknown>) => { try { await task(); await refreshWatchlists(); } catch (e) { notify((e as Error).message); } };

  const tick = selected ? gateway.ticks.get(selected.id) : undefined;
  const stale = !tick || tick.stale || isTickStale(tick, now);

  const banner = gateway.link === 'closed'
    ? { kind: 'error', text: 'Local server unreachable — reconnecting. Start it with `npm run dev`.' }
    : health && !health.credentialsConfigured
      ? { kind: 'warn', text: 'SAHI_KEY_ID / SAHI_SECRET are not set in .env. Live data is unavailable until a market-data-only key is configured.' }
      : gateway.status?.lastError ? { kind: 'warn', text: `Sahi: ${gateway.status.lastError}` } : null;

  return <div className={`app ${view === 'Market Flow' || view === 'Heatmap' ? 'wide' : ''}`}>
    <SideNav view={view} onView={setView} />
    <TopBar link={gateway.link} status={gateway.status} now={now} search={<SearchBox onSelect={select} />} />
    <WatchlistRail watchlists={watchlists} activeId={activeList} selectedId={selected?.id ?? null} ticks={gateway.ticks}
      onActivate={setActiveList} onSelect={select}
      onCreate={name => mutateList(async () => { const w = await api<{ id: number }>('/api/watchlists', { body: { name } }); setActiveList(w.id); })}
      onDelete={id => void mutateList(() => api(`/api/watchlists/${id}`, { method: 'DELETE' }))}
      onAdd={() => activeList != null && selected && void mutateList(() => api(`/api/watchlists/${activeList}/items`, { body: { instrumentId: selected.id } }))}
      onRemove={(listId, id) => void mutateList(() => api(`/api/watchlists/${listId}/items/${id}`, { method: 'DELETE' }))} />

    <main className="workspace">
      {banner && <div className={`banner ${banner.kind}`} role="status">{banner.text}</div>}
      {health && health.scripMasterImportedAt == null && gateway.link === 'open' && <div className="banner info">
        Scrip master not imported yet — search is empty until the first download finishes.
        <button className="link" onClick={() => api('/api/instruments/refresh', { method: 'POST' }).then(() => api<Health>('/api/health').then(setHealth)).catch(e => notify((e as Error).message))}>Retry import</button>
      </div>}

      {view === 'Market Flow'
        ? <MarketFlowView live={gateway.marketFlow} onOpen={openById} notify={notify} />
        : view === 'Heatmap'
        ? <HeatmapView onOpen={openById} />
        : view === 'Test Results'
        ? <ResearchView />
        : view === 'Auto Trade'
        ? <AutoTradeView instrument={selected} notify={notify} />
        : view === 'Option Selling'
        ? <OptionSellingView instrument={selected} notify={notify} />
        : view === 'Replay Practice'
        ? <PracticeView instrument={selected} notify={notify} />
        : view === 'Live Paper'
        ? <>
          <PaperTerminal instrument={selected} ticks={gateway.ticks} onStreamIds={onStreamIds} onPositions={onPositions} notify={notify} />
          <details className="pt-more"><summary>Account, order history &amp; journal</summary>
            <PaperView instrument={selected} ticks={gateway.ticks} onPositions={onPositions} onOpen={openById} notify={notify} />
          </details>
        </>
        : !selected
          ? <Empty>Search an instrument (<kbd>Ctrl K</kbd>) or pick one from a watchlist.
              {health?.scripMasterImportedAt != null && <small className="dim"> Scrip master imported {istDateTime(health.scripMasterImportedAt)} IST.</small>}</Empty>
          : <>
            <InstrumentHeader instrument={selected} tick={tick} stale={stale} mode={mode} onMode={setMode} />
            {view === 'Chart' && <div className="terminal-grid">
              <PriceChart candles={candles} size={size} range={effectiveRange} loading={candleState.loading} error={candleState.error} liveTick={tick}
                onSize={setSize} onRange={setRange} onReload={() => setReloadKey(k => k + 1)} structure={structure} levels={levels} />
              <div className="side-col">
                <LevelsPanel levels={levels} lastPrice={tick?.lastTradePricePaise ?? candles.at(-1)?.close ?? null} error={levelsError} />
                <TimeMachinePanel instrument={selected} lastPrice={tick?.lastTradePricePaise ?? candles.at(-1)?.close ?? null} />
                <OrderBlockPanel structure={structure} lastPrice={tick?.lastTradePricePaise ?? candles.at(-1)?.close ?? null} error={structureError} />
                <DepthPanel tick={tick} mode={mode} onDepthMode={() => setMode('DEPTH')} />
                <OrderFlowPanel snapshot={gateway.orderFlow.get(selected.id)} mode={mode} />
              </div>
            </div>}
            {view === 'Order Flow' && <OrderFlowView instrument={selected} tick={tick} snapshot={gateway.orderFlow.get(selected.id)} mode={mode} onDepthMode={() => setMode('DEPTH')} notify={notify} />}
            {view === 'Options' && <OptionChainView underlying={selected} underlyingTick={tick} onPick={openById} notify={notify} />}
            {view === 'Strategy' && <StrategyView instrument={selected} notify={notify} />}
          </>}
    </main>

    <div className="toasts" aria-live="polite">
      {notices.map(n => <div key={n.id} className={`toast ${n.kind}`}><span>{n.text}</span><button onClick={() => dismiss(n.id)} aria-label="Dismiss">×</button></div>)}
    </div>
  </div>;
}
