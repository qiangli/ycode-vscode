import { EventEmitter } from 'events';
import WebSocket from 'ws';

import { logError, logInfo, logWarn } from './output';
import { API_PREFIX } from './server';
import type { BusEvent, ClientMessage, SessionInfo, StatusInfo } from './types';

export class RestClient {
  constructor(
    private readonly baseUrl: string,
    private readonly token?: string,
  ) {}

  private headers(): Record<string, string> {
    const h: Record<string, string> = { 'content-type': 'application/json' };
    if (this.token) h.authorization = `Bearer ${this.token}`;
    return h;
  }

  async getStatus(): Promise<StatusInfo> {
    const r = await fetch(`${this.baseUrl}${API_PREFIX}/status`, { headers: this.headers() });
    if (!r.ok) throw new Error(`GET ${API_PREFIX}/status -> ${r.status}`);
    return r.json() as Promise<StatusInfo>;
  }

  async listSessions(): Promise<SessionInfo[]> {
    const r = await fetch(`${this.baseUrl}${API_PREFIX}/sessions`, { headers: this.headers() });
    if (!r.ok) throw new Error(`GET ${API_PREFIX}/sessions -> ${r.status}`);
    return r.json() as Promise<SessionInfo[]>;
  }

  async createSession(workDir?: string): Promise<SessionInfo> {
    const r = await fetch(`${this.baseUrl}${API_PREFIX}/sessions`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ work_dir: workDir ?? '' }),
    });
    if (!r.ok) throw new Error(`POST ${API_PREFIX}/sessions -> ${r.status}`);
    return r.json() as Promise<SessionInfo>;
  }
}

export interface WSEventHandlers {
  onEvent(ev: BusEvent): void;
  onOpen?(): void;
  onClose?(): void;
}

// WebSocket client that auto-reconnects with exponential backoff and resumes
// from the last seen event id (the server's bus replays missed events).
export class WSClient {
  private ws?: WebSocket;
  private lastEventId = 0;
  private closed = false;
  private retryDelayMs = 500;
  private readonly maxDelayMs = 15_000;
  private reconnectTimer?: NodeJS.Timeout;

  // Traffic accounting since the last drainStats() call. The memwatch
  // logger reads these every minute so a runaway event source (the bus
  // firehose suspected in the 2026-06 OOMs) is named in the ycode
  // output channel instead of silently inflating the extension host.
  private statMsgs = 0;
  private statBytes = 0;
  private statReconnects = 0;
  private statCounts = new Map<string, number>();

  drainStats(): { msgs: number; bytes: number; reconnects: number; counts: Map<string, number> } {
    const out = {
      msgs: this.statMsgs,
      bytes: this.statBytes,
      reconnects: this.statReconnects,
      counts: this.statCounts,
    };
    this.statMsgs = 0;
    this.statBytes = 0;
    this.statReconnects = 0;
    this.statCounts = new Map();
    return out;
  }

  constructor(
    private readonly baseUrl: string,
    private readonly sessionId: string,
    private readonly token: string | undefined,
    private readonly handlers: WSEventHandlers,
  ) {}

  start(): void {
    this.connect();
  }

  send(msg: ClientMessage): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      logWarn(`drop client msg type=${msg.type}: socket not open`);
      return;
    }
    this.ws.send(JSON.stringify(msg));
  }

  dispose(): void {
    this.closed = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.ws?.close();
  }

  private connect(): void {
    if (this.closed) return;

    const wsUrl = this.baseUrl.replace(/^http/, 'ws');
    const params = new URLSearchParams({ client_kind: 'vscode' });
    if (this.token) params.set('token', this.token);
    if (this.lastEventId > 0) params.set('last_event_id', String(this.lastEventId));
    const url = `${wsUrl}${API_PREFIX}/sessions/${encodeURIComponent(this.sessionId)}/ws?${params.toString()}`;

    logInfo(`ws connect ${url}`);
    this.ws = new WebSocket(url);

    this.ws.on('open', () => {
      this.retryDelayMs = 500;
      this.handlers.onOpen?.();
    });

    this.ws.on('message', (raw) => {
      try {
        const s = raw.toString();
        this.statMsgs++;
        this.statBytes += s.length;
        const ev = JSON.parse(s) as BusEvent;
        if (ev.type) this.statCounts.set(ev.type, (this.statCounts.get(ev.type) ?? 0) + 1);
        if (typeof ev.id === 'number' && ev.id > this.lastEventId) {
          this.lastEventId = ev.id;
        }
        this.handlers.onEvent(ev);
      } catch (err) {
        logError('ws parse error', err);
      }
    });

    this.ws.on('close', () => {
      this.handlers.onClose?.();
      if (this.closed) return;
      this.scheduleReconnect();
    });

    this.ws.on('error', (err) => {
      // 'close' is emitted right after; use logWarn so retries aren't noisy.
      logWarn(`ws error: ${err.message}`);
    });
  }

  private scheduleReconnect(): void {
    const delay = this.retryDelayMs;
    this.retryDelayMs = Math.min(this.maxDelayMs, this.retryDelayMs * 2);
    this.statReconnects++;
    logInfo(`ws reconnect in ${delay}ms (last_event_id=${this.lastEventId})`);
    this.reconnectTimer = setTimeout(() => this.connect(), delay);
  }
}

// Convenience union of handlers + emitter. The chat panel and the edit
// handler both need to receive events; the emitter fans them out.
export class EventStream extends EventEmitter {
  constructor(private readonly ws: WSClient) {
    super();
  }

  send(msg: ClientMessage): void {
    this.ws.send(msg);
  }

  static wire(
    baseUrl: string,
    sessionId: string,
    token: string | undefined,
  ): { stream: EventStream; ws: WSClient } {
    const stream = new (class extends EventStream {
      constructor(ws: WSClient) {
        super(ws);
      }
    })(undefined as unknown as WSClient);
    const ws = new WSClient(baseUrl, sessionId, token, {
      onEvent: (ev) => stream.emit(ev.type, ev),
      onOpen: () => stream.emit('__open__'),
      onClose: () => stream.emit('__close__'),
    });
    // Replace the placeholder ws inside stream so .send() works.
    (stream as unknown as { ws: WSClient }).ws = ws;
    ws.start();
    return { stream, ws };
  }
}
