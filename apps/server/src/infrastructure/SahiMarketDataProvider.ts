import { monitorEventLoopDelay } from 'node:perf_hooks';
import WebSocket from 'ws';
import protobuf from 'protobufjs';
import type { DepthLevel, LiveTick, StreamMode } from '@flow/shared';
import type { MarketDataProvider } from '../domain/interfaces.js';
import { config } from '../config.js';
import { SahiAuthService, SahiAuthenticationError } from './SahiAuthService.js';

const schema = `syntax="proto3"; package sahi.direct.marketdata.v1;
enum ExchangeSegment { EXCHANGE_SEGMENT_INVALID=0; EXCHANGE_SEGMENT_NSE=1; EXCHANGE_SEGMENT_BSE=2; EXCHANGE_SEGMENT_NFO=3; EXCHANGE_SEGMENT_BFO=4; }
enum InstrumentType { INSTRUMENT_TYPE_INVALID=0; INSTRUMENT_TYPE_INDEX=1; INSTRUMENT_TYPE_STOCK=2; INSTRUMENT_TYPE_ETF=3; INSTRUMENT_TYPE_INDEX_FUT=4; INSTRUMENT_TYPE_INDEX_OPT_CE=5; INSTRUMENT_TYPE_INDEX_OPT_PE=6; INSTRUMENT_TYPE_STOCK_FUT=7; INSTRUMENT_TYPE_STOCK_OPT_CE=8; INSTRUMENT_TYPE_STOCK_OPT_PE=9; }
enum Mode { MODE_INVALID=0; MODE_LTP=1; MODE_QUOTE=2; MODE_DEPTH=3; }
message ClientMessage { oneof payload { Subscribe subscribe=1; Unsubscribe unsubscribe=2; ModeChange mode_change=3; } }
message Subscribe { Mode mode=1; repeated int64 instrument_ids=2; }
message Unsubscribe { repeated int64 instrument_ids=2; }
message ModeChange { Mode mode=1; repeated int64 instrument_ids=2; }
message ServerMessage { oneof payload { Ack ack=1; LtpTick ltp_tick=2; QuoteTick quote_tick=3; DepthTick depth_tick=4; StreamError error=5; } }
message Ack { enum Action { ACTION_INVALID=0; ACTION_SUBSCRIBE=1; ACTION_UNSUBSCRIBE=2; ACTION_MODE_CHANGE=3; } Action action=1; repeated int64 instrument_ids=2; }
message StreamError { string code=1; string message=2; }
message LtpTick { int64 instrument_id=1; ExchangeSegment exchange_segment=2; InstrumentType instrument_type=3; int64 last_trade_price=4; optional int64 last_trade_time=5; }
message QuoteTick { int64 instrument_id=1; ExchangeSegment exchange_segment=2; InstrumentType instrument_type=3; int64 last_trade_price=4; optional int64 last_trade_time=5; int64 volume_today=6; int64 dpr_upper=7; int64 dpr_lower=8; optional int64 prev_open_interest=9; optional int64 open_interest=10; int64 total_buy_qty=13; int64 total_sell_qty=14; int64 prev_close_price=15; int64 open_price=16; int64 high_price=17; int64 low_price=18; int64 average_price=19; int64 last_trade_qty=20; int64 yearly_high=21; int64 yearly_low=22; }
message DepthTick { int64 instrument_id=1; ExchangeSegment exchange_segment=2; InstrumentType instrument_type=3; int64 last_trade_price=4; optional int64 last_trade_time=5; int64 volume_today=6; int64 dpr_upper=7; int64 dpr_lower=8; optional int64 prev_open_interest=9; optional int64 open_interest=10; repeated DepthLevel best_buys=11; repeated DepthLevel best_sells=12; int64 total_buy_qty=13; int64 total_sell_qty=14; int64 prev_close_price=15; int64 open_price=16; int64 high_price=17; int64 low_price=18; int64 average_price=19; int64 last_trade_qty=20; int64 yearly_high=21; int64 yearly_low=22; }
message DepthLevel { int64 price=1; int64 qty=2; int64 num_orders=3; }`;

// Parsed once at module load; parsing per frame was the hot path.
const root = protobuf.parse(schema).root;
export const ClientMessage = root.lookupType('sahi.direct.marketdata.v1.ClientMessage');
export const ServerMessage = root.lookupType('sahi.direct.marketdata.v1.ServerMessage');

const MODE_NUMBER: Record<StreamMode, number> = { LTP: 1, QUOTE: 2, DEPTH: 3 };
const CONNECTION_LIMIT_COOLDOWN_MS = 120_000;
const MAX_IDS = 1000;

type RawLevel = { price?: unknown; qty?: unknown; numOrders?: unknown };
const toLevels = (levels: unknown): DepthLevel[] | undefined =>
  Array.isArray(levels) ? (levels as RawLevel[]).map(l => ({ price: Number(l.price ?? 0), qty: Number(l.qty ?? 0), numOrders: Number(l.numOrders ?? 0) })) : undefined;
const nullable = (value: unknown): number | null => (value == null ? null : Number(value));

export type DecodedFrame = { kind: 'tick'; tick: LiveTick } | { kind: 'error'; message: string } | { kind: 'other' };

/** Decodes one binary server frame. Prices stay in paise exactly as Sahi sends them. */
export function decodeServerFrame(buffer: Uint8Array, receivedAt = Date.now()): DecodedFrame {
  const obj = ServerMessage.toObject(ServerMessage.decode(buffer), { longs: Number, enums: Number, oneofs: true }) as Record<string, any>;
  if (obj.error) return { kind: 'error', message: `${obj.error.code || 'STREAM_ERROR'}: ${obj.error.message ?? ''}` };
  const payload = obj.ltpTick ?? obj.quoteTick ?? obj.depthTick;
  if (!payload) return { kind: 'other' };

  const lastTradeTime = nullable(payload.lastTradeTime);
  const tick: LiveTick = {
    instrumentId: Number(payload.instrumentId), exchangeSegment: Number(payload.exchangeSegment ?? 0), instrumentType: Number(payload.instrumentType ?? 0),
    lastTradePricePaise: Number(payload.lastTradePrice ?? 0), lastTradeTime, receivedAt, stale: false
  };
  if (!obj.ltpTick) {
    tick.quote = {
      lastTradePrice: tick.lastTradePricePaise, lastTradeTime, lastTradeQty: Number(payload.lastTradeQty ?? 0),
      volumeToday: Number(payload.volumeToday ?? 0), averagePrice: Number(payload.averagePrice ?? 0),
      openPrice: Number(payload.openPrice ?? 0), highPrice: Number(payload.highPrice ?? 0), lowPrice: Number(payload.lowPrice ?? 0),
      prevClosePrice: Number(payload.prevClosePrice ?? 0), dprUpper: Number(payload.dprUpper ?? 0), dprLower: Number(payload.dprLower ?? 0),
      yearlyHigh: Number(payload.yearlyHigh ?? 0), yearlyLow: Number(payload.yearlyLow ?? 0),
      prevOpenInterest: nullable(payload.prevOpenInterest), openInterest: nullable(payload.openInterest),
      totalBuyQty: Number(payload.totalBuyQty ?? 0), totalSellQty: Number(payload.totalSellQty ?? 0),
      bestBuys: obj.depthTick ? toLevels(payload.bestBuys) ?? [] : undefined,
      bestSells: obj.depthTick ? toLevels(payload.bestSells) ?? [] : undefined
    };
  }
  return { kind: 'tick', tick };
}

const MODE_RANK: Record<StreamMode, number> = { LTP: 0, QUOTE: 1, DEPTH: 2 };
const richer = (a: StreamMode | undefined, b: StreamMode): StreamMode => (a && MODE_RANK[a] >= MODE_RANK[b] ? a : b);

/**
 * Effective per-instrument mode: pinned instruments first (background work must not be dropped by the UI),
 * then UI-requested ones; an instrument wanted by both gets the richer mode. Capped at `max` instruments.
 */
export function effectiveModes(pinned: Map<number, StreamMode>, requested: number[], uiMode: StreamMode, max = MAX_IDS): Map<number, StreamMode> {
  const out = new Map<number, StreamMode>();
  for (const [id, mode] of pinned) { if (out.size >= max) break; out.set(id, mode); }
  for (const id of requested) {
    if (out.has(id)) out.set(id, richer(out.get(id), uiMode));
    else if (out.size < max) out.set(id, uiMode);
  }
  return out;
}

/** Messages that move the stream from `previous` to `next`: unsubscribe, subscribe new IDs, mode-change the rest. */
export function planSubscriptionChange(previous: Map<number, StreamMode>, next: Map<number, StreamMode>) {
  const unsubscribe = [...previous.keys()].filter(id => !next.has(id));
  const subscribe = new Map<StreamMode, number[]>();
  const modeChange = new Map<StreamMode, number[]>();
  for (const [id, mode] of next) {
    const before = previous.get(id);
    const target = before === undefined ? subscribe : before !== mode ? modeChange : null;
    if (target) target.set(mode, [...(target.get(mode) ?? []), id]);
  }
  return { unsubscribe, subscribe, modeChange };
}

export class SahiMarketDataProvider implements MarketDataProvider {
  private socket?: WebSocket;
  /** What the open connection is subscribed to (cleared on disconnect; everything is re-sent on connect). */
  private subscribed = new Map<number, StreamMode>();
  private reconnectTimer?: NodeJS.Timeout;
  private attempt = 0;
  private stopped = false;
  private connected = false;
  private authenticated = false;
  private connecting = false;
  private lastError: string | null = null;
  private mode: StreamMode = 'LTP';
  /** IDs requested by the UI (in the UI's mode), and IDs pinned by background work with their own mode — the stream carries the union. */
  private requested: number[] = [];
  /** Pins per owner ('default' for the existing engines). An instrument stays pinned while any owner pins it, in the richest mode. */
  private pinsByOwner = new Map<string, Map<number, StreamMode>>();
  private get pinned(): Map<number, StreamMode> {
    const out = new Map<number, StreamMode>();
    for (const pins of this.pinsByOwner.values()) for (const [id, mode] of pins) out.set(id, richer(out.get(id), mode));
    return out;
  }

  constructor(private auth: SahiAuthService, private onTick: (tick: LiveTick) => void,
    private onEvent?: (e: { type: 'CONNECTED' | 'DISCONNECTED'; code?: number; message?: string }) => void) {}

  async startSubscriptions(ids: number[], mode: StreamMode = 'LTP'): Promise<void> {
    this.stopped = false;
    this.requested = [...new Set(ids)];
    this.mode = mode;
    await this.apply();
  }

  /** Keep these instruments subscribed in `mode` regardless of what the UI requests (pinned IDs come first within the 1000 cap). */
  async pin(ids: number[], mode: StreamMode = 'QUOTE', owner = 'default'): Promise<void> {
    const pins = this.pinsByOwner.get(owner) ?? new Map<number, StreamMode>();
    this.pinsByOwner.set(owner, pins);
    let changed = false;
    for (const id of ids) {
      const target = richer(pins.get(id), mode);
      if (pins.get(id) !== target) { pins.set(id, target); changed = true; }
    }
    if (changed) { this.stopped = false; await this.apply(); }
  }

  /** Removes only `owner`'s pins; an instrument another owner still pins stays subscribed. */
  async unpin(ids: number[], owner = 'default'): Promise<void> {
    const pins = this.pinsByOwner.get(owner);
    if (!pins) return;
    let changed = false;
    for (const id of ids) changed = pins.delete(id) || changed;
    if (changed) await this.apply();
  }

  async changeMode(ids: number[], mode: StreamMode): Promise<void> {
    await this.startSubscriptions([...new Set([...this.requested, ...ids])], mode);
  }

  /** True when an owner other than `owner` pins this instrument. */
  pinnedByOther(instrumentId: number, owner: string): boolean {
    for (const [o, pins] of this.pinsByOwner) if (o !== owner && pins.has(instrumentId)) return true;
    return false;
  }

  /** True when the UI asked for this instrument (background-only instruments are not forwarded to browsers per tick). */
  isRequested(instrumentId: number): boolean { return this.requested.includes(instrumentId); }

  private async apply(): Promise<void> {
    const next = effectiveModes(this.pinned, this.requested, this.mode);
    if (this.isOpen()) {
      const plan = planSubscriptionChange(this.subscribed, next);
      if (plan.unsubscribe.length) this.send({ unsubscribe: { instrumentIds: plan.unsubscribe } });
      for (const [mode, ids] of plan.subscribe) this.send({ subscribe: { mode: MODE_NUMBER[mode], instrumentIds: ids } });
      for (const [mode, ids] of plan.modeChange) this.send({ modeChange: { mode: MODE_NUMBER[mode], instrumentIds: ids } });
      this.subscribed = next;
      return;
    }
    // A pending connect/reconnect will subscribe to the latest set once open.
    if (!next.size || this.connecting || this.socket?.readyState === WebSocket.CONNECTING || this.reconnectTimer) return;
    await this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    this.socket?.close(1000, 'Stopped');
    this.socket = undefined;
  }

  status() {
    const wanted = effectiveModes(this.pinned, this.requested, this.mode);
    return { connected: this.connected, authenticated: this.authenticated, subscribedInstrumentIds: [...wanted.keys()], lastError: this.lastError };
  }

  private isOpen(): boolean { return this.socket?.readyState === WebSocket.OPEN; }

  private async connect(): Promise<void> {
    if (this.stopped || this.connecting) return;
    this.connecting = true;
    try {
      const token = await this.auth.getToken();
      this.authenticated = true;
      const socket = new WebSocket(config.SAHI_MARKETDATA_WS_URL, { headers: { Authorization: `Bearer ${token.accessToken}` } });
      this.socket = socket;
      socket.on('open', () => {
        this.connecting = false;
        this.connected = true;
        this.attempt = 0;
        this.lastError = null;
        this.subscribed = new Map();
        void this.apply();
        this.onEvent?.({ type: 'CONNECTED' });
      });
      socket.on('message', (data: WebSocket.RawData) => this.handleFrame(data));
      socket.on('close', (code) => {
        this.connecting = false;
        this.connected = false;
        this.subscribed = new Map();
        if (this.socket === socket) this.socket = undefined;
        if (this.stopped) return;
        this.onEvent?.({ type: 'DISCONNECTED', code });
        if (code === 4401) { this.authenticated = false; this.auth.invalidate(); }
        if (code === 4429) {
          this.lastError = 'Sahi tick-stream connection limit reached (5 per token). Close other Sahi tick-stream clients; retrying in 2 minutes.';
          this.scheduleReconnect(CONNECTION_LIMIT_COOLDOWN_MS);
          return;
        }
        if (code === 4408) this.lastError = 'Sahi tick stream closed the connection (4408). Reconnecting.';
        this.scheduleReconnect();
      });
      socket.on('error', (error) => { this.lastError = error.message; });
    } catch (error) {
      this.connecting = false;
      this.authenticated = false;
      this.lastError = error instanceof SahiAuthenticationError ? error.message : String(error);
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(delayMs?: number): void {
    if (this.reconnectTimer || this.stopped) return;
    const delay = delayMs ?? Math.min(30_000, 1000 * 2 ** this.attempt);
    this.attempt++;
    this.reconnectTimer = setTimeout(() => { this.reconnectTimer = undefined; void this.connect(); }, delay);
    this.reconnectTimer.unref();
  }

  private send(payload: Record<string, unknown>): void {
    if (!this.socket || !this.isOpen()) return;
    this.socket.send(ClientMessage.encode(ClientMessage.create(payload)).finish());
  }

  private handleFrame(data: WebSocket.RawData): void {
    const started = performance.now();
    try {
      const buffer = Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data);
      const frame = decodeServerFrame(buffer);
      if (frame.kind === 'tick') this.onTick(frame.tick);
      else if (frame.kind === 'error') this.lastError = frame.message;
    } catch (error) { this.lastError = `Tick decode error: ${String(error)}`; }
    this.load.frames++;
    this.load.busyMs += performance.now() - started;
  }

  private load = { frames: 0, busyMs: 0, since: Date.now() };
  private loopDelay = (() => { const h = monitorEventLoopDelay({ resolution: 20 }); h.enable(); return h; })();

  /**
   * Feed load since the last call: frames/s, ms of handling per second, and the worst event-loop stall.
   * Sahi closes with 4408 when our pong is >15 s late — i.e. when the event loop is stalled.
   */
  metrics() {
    const seconds = Math.max(0.001, (Date.now() - this.load.since) / 1000);
    const out = {
      framesPerSec: Math.round(this.load.frames / seconds),
      handlingMsPerSec: Math.round(this.load.busyMs / seconds * 10) / 10,
      maxEventLoopDelayMs: Math.round(this.loopDelay.max / 1e6),
      p99EventLoopDelayMs: Math.round(this.loopDelay.percentile(99) / 1e6),
      subscribed: this.subscribed.size, windowSeconds: Math.round(seconds)
    };
    this.load = { frames: 0, busyMs: 0, since: Date.now() };
    this.loopDelay.reset();
    return out;
  }
}
