import { useCallback, useEffect, useRef, useState } from 'react';
import type { GatewayMessage, GatewayStatus, LiveTick, MarketFlowFrame, OrderFlowSnapshot } from '@flow/shared';

export type ServerLink = 'connecting' | 'open' | 'closed';

const FLUSH_MS = 200;

/**
 * Live connection to the local server's /ws gateway. Reconnects with backoff.
 * Ticks are buffered in refs and flushed to React at most every 200 ms so bursts don't re-render per frame.
 */
export function useGateway() {
  const ticks = useRef(new Map<number, LiveTick>());
  const orderFlow = useRef(new Map<number, OrderFlowSnapshot>());
  const marketFlow = useRef<{ frame: MarketFlowFrame; lastTradeAt: number | null } | null>(null);
  const dirty = useRef(false);
  const [version, setVersion] = useState(0);
  const [status, setStatus] = useState<GatewayStatus | null>(null);
  const [link, setLink] = useState<ServerLink>('connecting');

  useEffect(() => {
    let socket: WebSocket | undefined;
    let retry: number | undefined;
    let attempt = 0;
    let disposed = false;

    const connect = () => {
      setLink('connecting');
      socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
      socket.onopen = () => { attempt = 0; setLink('open'); };
      socket.onmessage = (event) => {
        const message = JSON.parse(event.data) as GatewayMessage;
        if (message.type === 'tick') { ticks.current.set(message.tick.instrumentId, message.tick); dirty.current = true; }
        else if (message.type === 'orderflow') { orderFlow.current.set(message.snapshot.instrumentId, message.snapshot); dirty.current = true; }
        else if (message.type === 'status') setStatus(message.status);
        else if (message.type === 'marketflow') { marketFlow.current = { frame: message.frame, lastTradeAt: message.lastTradeAt }; dirty.current = true; }
      };
      socket.onclose = () => {
        if (disposed) return;
        setLink('closed');
        setStatus(null);
        retry = window.setTimeout(connect, Math.min(10_000, 500 * 2 ** attempt++));
      };
    };
    connect();
    const flush = window.setInterval(() => {
      if (!dirty.current) return;
      dirty.current = false;
      setVersion(v => v + 1);
    }, FLUSH_MS);
    return () => { disposed = true; window.clearTimeout(retry); window.clearInterval(flush); socket?.close(); };
  }, []);

  /** Seed a REST snapshot (already marked stale) unless a live tick has arrived. */
  const seed = useCallback((tick: LiveTick) => {
    if (ticks.current.has(tick.instrumentId)) return;
    ticks.current.set(tick.instrumentId, tick);
    dirty.current = true;
  }, []);

  return { ticks: ticks.current, orderFlow: orderFlow.current, marketFlow: marketFlow.current, status, link, version, seed };
}
