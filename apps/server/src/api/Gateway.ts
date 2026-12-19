import { WebSocketServer, WebSocket } from 'ws';
import type { IncomingMessage, Server } from 'node:http';
import { isTickStale, type GatewayMessage, type GatewayStatus, type LiveTick, type MarketFlowFrame, type OrderFlowSnapshot } from '@flow/shared';

const HEARTBEAT_MS = 30_000;

/** Browser-facing real-time channel at /ws. Sends JSON GatewayMessage frames. */
export class Gateway {
  private clients = new Set<WebSocket>();
  private alive = new WeakSet<WebSocket>();
  private latest = new Map<number, LiveTick>();
  private lastStatus?: GatewayStatus;
  private heartbeat: NodeJS.Timeout;
  private wss: WebSocketServer;

  /** `authorize` decides from the upgrade request (cookies) whether a browser may connect; refused upgrades get 401. */
  constructor(server: Server, authorize: (req: IncomingMessage) => boolean = () => true) {
    this.wss = new WebSocketServer({ server, path: '/ws', verifyClient: (info, done) => (authorize(info.req) ? done(true) : done(false, 401, 'Sign in first')) });
    this.wss.on('connection', (socket) => {
      this.clients.add(socket);
      this.alive.add(socket);
      socket.on('pong', () => this.alive.add(socket));
      socket.on('close', () => this.clients.delete(socket));
      socket.on('error', () => this.clients.delete(socket));
      if (this.lastStatus) this.sendTo(socket, { type: 'status', status: this.lastStatus });
      for (const tick of this.latest.values()) this.sendTo(socket, { type: 'tick', tick: this.withStale(tick) });
    });
    this.heartbeat = setInterval(() => {
      for (const socket of this.clients) {
        if (!this.alive.has(socket)) { socket.terminate(); this.clients.delete(socket); continue; }
        this.alive.delete(socket);
        socket.ping();
      }
    }, HEARTBEAT_MS).unref();
  }

  /** Most recent tick for an instrument with freshly evaluated staleness. */
  latestTick(instrumentId: number): LiveTick | undefined {
    const tick = this.latest.get(instrumentId);
    return tick && this.withStale(tick);
  }

  publish(tick: LiveTick): void {
    this.latest.set(tick.instrumentId, tick);
    this.broadcast({ type: 'tick', tick: this.withStale(tick) });
  }

  publishOrderFlow(snapshot: OrderFlowSnapshot): void {
    this.broadcast({ type: 'orderflow', snapshot });
  }

  publishMarketFlow(frame: MarketFlowFrame, lastTradeAt: number | null): void {
    this.broadcast({ type: 'marketflow', frame, lastTradeAt });
  }

  publishStatus(status: GatewayStatus): void {
    this.lastStatus = status;
    this.broadcast({ type: 'status', status });
  }

  close(): void {
    clearInterval(this.heartbeat);
    for (const socket of this.clients) socket.terminate();
    this.wss.close();
  }

  private withStale(tick: LiveTick): LiveTick {
    return { ...tick, stale: isTickStale(tick) };
  }

  private sendTo(socket: WebSocket, message: GatewayMessage): void {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
  }

  private broadcast(message: GatewayMessage): void {
    if (!this.clients.size) return;
    const payload = JSON.stringify(message);
    for (const client of this.clients) if (client.readyState === WebSocket.OPEN) client.send(payload);
  }
}
