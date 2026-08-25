import WebSocket from 'ws';

export interface CdpResponse {
  id: number;
  result?: Record<string, unknown>;
  error?: { message: string; data?: string };
}

export type CdpEvent = { method: string; params: Record<string, unknown> };

/**
 * Minimal CDP websocket client for one browser target (page).
 * Reconnect is handled by callers; commands are queued until the socket opens.
 */
export class CdpConnection {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }>();
  private listeners = new Map<string, Array<(p: Record<string, unknown>) => void>>();
  public readonly targetId: string;

  constructor(wsUrl: string, targetId: string) {
    this.targetId = targetId;
    this.ws = new WebSocket(wsUrl, { maxPayload: 512 * 1024 * 1024 });
    this.ws.on('message', (data) => this.onMessage(JSON.parse(String(data))));
    this.ws.on('error', () => {/* caller surfaces via command rejection */});
  }

  get ready(): Promise<void> {
    if (this.ws.readyState === WebSocket.OPEN) return Promise.resolve();
    return new Promise((resolve, reject) => {
      this.ws.once('open', resolve);
      this.ws.once('error', reject);
    });
  }

  on(event: string, handler: (p: Record<string, unknown>) => void): void {
    const list = this.listeners.get(event) ?? [];
    list.push(handler);
    this.listeners.set(event, list);
  }

  private onMessage(msg: Record<string, unknown>): void {
    if (typeof msg['id'] === 'number') {
      const p = this.pending.get(msg['id'] as number);
      if (!p) return;
      this.pending.delete(msg['id'] as number);
      if (msg['error']) p.reject(new Error(String((msg['error'] as { message?: string }).message ?? 'CDP error')));
      else p.resolve((msg['result'] ?? {}) as Record<string, unknown>);
      return;
    }
    if (typeof msg['method'] === 'string') {
      const handlers = this.listeners.get(msg['method'] as string);
      if (handlers) for (const h of handlers) h((msg['params'] ?? {}) as Record<string, unknown>);
    }
  }

  async send(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    await this.ready;
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP timeout: ${method}`));
        }
      }, 30_000);
    });
  }

  close(): void {
    try { this.ws.close(); } catch { /* already gone */ }
  }
}

export interface TargetInfo {
  id: string;
  title: string;
  url: string;
  type: string;
  webSocketDebuggerUrl?: string;
}

/** List CDP targets over the HTTP debug endpoint. */
export async function listTargets(port: number): Promise<TargetInfo[]> {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`);
  if (!res.ok) throw new Error(`Chrome debug endpoint not reachable on port ${port} (HTTP ${res.status})`);
  return (await res.json()) as TargetInfo[];
}

export async function newTarget(port: number, url?: string): Promise<TargetInfo> {
  const u = new URL(`http://127.0.0.1:${port}/json/new`);
  if (url) u.searchParams.set('url', url);
  const res = await fetch(u, { method: 'PUT' });
  if (!res.ok) throw new Error(`Failed to open tab (HTTP ${res.status})`);
  return (await res.json()) as TargetInfo;
}

export async function closeTarget(port: number, targetId: string): Promise<void> {
  await fetch(`http://127.0.0.1:${port}/json/close/${targetId}`);
}

export async function activateTarget(port: number, targetId: string): Promise<void> {
  await fetch(`http://127.0.0.1:${port}/json/activate/${targetId}`).catch(() => {});
}
