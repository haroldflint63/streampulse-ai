import type { Server as HttpServer } from 'node:http';
import type { WsMessage } from '@streampulse/shared';
import { type WebSocket, WebSocketServer } from 'ws';
import { log } from '../util/logger.js';

const MAX_BUFFER_BYTES = 1 << 20;
const PING_MS = 25_000;

interface Client {
  alive: boolean;
}

/**
 * Sends every message to every connected browser.
 *  - A browser that reads too slowly misses messages instead of filling the server's memory. The
 *    next snapshot replaces what it missed.
 *  - A browser that stops answering pings is closed. Otherwise a lost Wi-Fi link would look
 *    connected for many minutes.
 */
export class WsGateway {
  private wss: WebSocketServer;
  private clients = new Map<WebSocket, Client>();
  private timer: NodeJS.Timeout;
  readonly serverId = `srv-${Math.random().toString(36).slice(2, 8)}`;
  skipped = 0;

  constructor(
    server: HttpServer,
    opts: { path: string; demoMode: boolean; greet?: () => WsMessage[]; maxClients?: number },
  ) {
    this.wss = new WebSocketServer({ server, path: opts.path, maxPayload: 4_096 });
    this.wss.on('connection', (ws) => {
      if (this.clients.size >= (opts.maxClients ?? 5_000)) {
        ws.close(1013, 'server is full');
        return;
      }
      const client: Client = { alive: true };
      this.clients.set(ws, client);
      this.send(ws, { type: 'hello', data: { serverId: this.serverId, demoMode: opts.demoMode } });
      for (const m of opts.greet?.() ?? []) this.send(ws, m);
      ws.on('pong', () => {
        client.alive = true;
      });
      ws.on('message', (raw) => {
        // The only thing a browser may say: "ping", to measure the round trip.
        try {
          const m = JSON.parse(String(raw)) as { type?: string; sentAt?: number };
          if (m.type === 'ping' && typeof m.sentAt === 'number') {
            this.send(ws, { type: 'pong', data: { sentAt: m.sentAt } });
          }
        } catch {
          ws.close(1007, 'expected JSON');
        }
      });
      ws.on('close', () => this.clients.delete(ws));
      ws.on('error', (err) => log.warn('[ws] client error', { err: String(err) }));
    });
    this.timer = setInterval(() => {
      for (const [ws, c] of this.clients) {
        if (!c.alive) {
          ws.terminate();
          continue;
        }
        c.alive = false;
        ws.ping();
      }
    }, PING_MS);
    this.timer.unref();
  }

  broadcast(msg: WsMessage): void {
    if (this.clients.size === 0) return;
    const payload = JSON.stringify(msg);
    for (const ws of this.clients.keys()) this.sendRaw(ws, payload);
  }

  private send(ws: WebSocket, msg: WsMessage): void {
    this.sendRaw(ws, JSON.stringify(msg));
  }

  private sendRaw(ws: WebSocket, payload: string): void {
    if (ws.readyState !== ws.OPEN) return;
    if (ws.bufferedAmount > MAX_BUFFER_BYTES) {
      this.skipped += 1;
      return;
    }
    ws.send(payload);
  }

  get clientCount(): number {
    return this.clients.size;
  }

  async close(): Promise<void> {
    clearInterval(this.timer);
    for (const ws of this.clients.keys()) ws.close(1001, 'server is restarting');
    await new Promise<void>((done) => {
      this.wss.close(() => done());
      setTimeout(() => {
        for (const ws of this.clients.keys()) ws.terminate();
        done();
      }, 500).unref();
    });
  }
}
