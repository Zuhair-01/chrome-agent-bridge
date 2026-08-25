import { CdpConnection, type TargetInfo, activateTarget, closeTarget, listTargets, newTarget } from './cdp.js';
import { ANNOTATE_FN, ELEMENT_BOX_FN, READ_TEXT_FN, findFn } from './inject.js';

/** High-level handle for one open tab. All verbs funnel through here. */
export class Tab {
  private conn: CdpConnection | null = null;
  private events: Array<{ method: string; params: Record<string, unknown> }> = [];
  public consoleMessages: string[] = [];

  constructor(
    public readonly port: number,
    public info: TargetInfo,
    private readonly opts: { record?: boolean } = {},
  ) {}

  static async attach(port: number, targetId: string): Promise<Tab> {
    const targets = await listTargets(port);
    const info = targets.find((t) => t.id === targetId);
    if (!info) throw new Error(`Tab ${targetId} no longer exists`);
    return new Tab(port, info);
  }

  async connect(): Promise<CdpConnection> {
    if (this.conn) return this.conn;
    if (!this.info.webSocketDebuggerUrl) {
      const targets = await listTargets(this.port);
      const fresh = targets.find((t) => t.id === this.info.id);
      if (!fresh?.webSocketDebuggerUrl) throw new Error('Tab has no debugger URL (is it a real page?)');
      this.info = fresh;
    }
    const conn = new CdpConnection(this.info.webSocketDebuggerUrl!, this.info.id);
    await conn.send('Page.enable');
    await conn.send('Runtime.enable');
    await conn.send('Network.enable');
    if (this.opts.record) {
      conn.on('Network.requestWillBeSent', (p) => this.events.push({ method: 'net', params: p }));
      conn.on('Runtime.consoleAPICalled', (p) => {
        const text = ((p['args'] as unknown[]) ?? [])
          .map((a) => String((a as { value?: unknown; description?: unknown })?.value ?? (a as { description?: unknown })?.description ?? ''))
          .join(' ');
        this.consoleMessages.push(text);
      });
      conn.on('Runtime.exceptionThrown', (p) => {
        const d = (p['exceptionDetails'] ?? {}) as { text?: string };
        this.consoleMessages.push('EXCEPTION: ' + (d.text ?? 'unknown'));
      });
    }
    this.conn = conn;
    return conn;
  }

  disconnect(): void {
    this.conn?.close();
    this.conn = null;
  }

  /** Runtime.evaluate an expression and return its JSON-stringified result value. */
  async eval<T = unknown>(expression: string): Promise<T> {
    const conn = await this.connect();
    const res = await conn.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    const r = res['result'] as { type?: string; value?: T; description?: string; subtype?: string };
    if (res['exceptionDetails']) throw new Error('JS error: ' + JSON.stringify(res['exceptionDetails']));
    if (r && r.type === 'undefined') return undefined as T;
    return (r?.value !== undefined ? r.value : (r?.description as unknown)) as T;
  }

  async goto(url: string): Promise<void> {
    const conn = await this.connect();
    await conn.send('Page.navigate', { url });
    await this.settle(1200);
    // Refresh cached target info (url/title) post-navigation.
    try {
      const targets = await listTargets(this.port);
      const fresh = targets.find((t) => t.id === this.info.id);
      if (fresh) this.info = fresh;
    } catch { /* keep stale info */ }
  }

  async settle(extraMs = 400, maxMs = 8000): Promise<void> {
    const conn = await this.connect();
    const start = Date.now();
    while (Date.now() - start < maxMs) {
      try {
        const ready = await this.eval<boolean>(`document.readyState === 'complete' || document.readyState === 'interactive'`);
        if (ready) break;
      } catch { /* navigating */ }
      await sleep(150);
    }
    await sleep(extraMs);
  }

  async tree(): Promise<string> {
    return this.eval<string>(ANNOTATE_FN);
  }

  async find(query: string): Promise<string> {
    return this.eval<string>(findFn(query));
  }

  async readText(): Promise<string> {
    return this.eval<string>(READ_TEXT_FN);
  }

  async screenshot(format: 'png' | 'jpeg' = 'png'): Promise<Buffer> {
    const conn = await this.connect();
    const res = await conn.send('Page.captureScreenshot', { format, quality: format === 'jpeg' ? 80 : undefined });
    return Buffer.from(String(res['data']), 'base64');
  }

  async pdf(): Promise<Buffer> {
    const conn = await this.connect();
    const res = await conn.send('Page.printToPDF', {});
    return Buffer.from(String(res['data']), 'base64');
  }

  /** Real OS-level mouse click at the center of a ref's bounding box. */
  async clickRef(ref: string): Promise<string> {
    const boxJson = await this.eval<string>(`${ELEMENT_BOX_FN}(${JSON.stringify(ref)})`);
    const box = JSON.parse(boxJson) as { x?: number; y?: number; error?: string };
    if (box.error) return box.error;
    await this.clickAt(box.x!, box.y!);
    // Return what changed: re-annotate so the agent sees the post-click state.
    await this.settle(300, 3000);
    return `clicked ${ref}`;
  }

  async clickAt(x: number, y: number): Promise<void> {
    const conn = await this.connect();
    for (const type of ['mousePressed', 'mouseReleased'] as const) {
      await conn.send('Input.dispatchMouseEvent', {
        type, x, y, button: 'left', clickCount: 1,
        buttons: type === 'mousePressed' ? 1 : 0,
      });
    }
  }

  async hoverAt(x: number, y: number): Promise<void> {
    const conn = await this.connect();
    await conn.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  }

  async scrollTo(x: number, y: number): Promise<void> {
    const conn = await this.connect();
    await conn.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: y });
  }

  /** Click a ref then type into it with real key events. */
  async typeIntoRef(ref: string, text: string): Promise<string> {
    const msg = await this.clickRef(ref);
    if (msg.startsWith('stale')) return msg;
    await this.typeText(text);
    return `typed into ${ref}`;
  }

  async typeText(text: string): Promise<void> {
    const conn = await this.connect();
    await conn.send('Input.insertText', { text });
  }

  async pressKey(key: string): Promise<void> {
    const conn = await this.connect();
    const codes: Record<string, { code: string; keyCode: number }> = {
      Enter: { code: 'Enter', keyCode: 13 },
      Tab: { code: 'Tab', keyCode: 9 },
      Escape: { code: 'Escape', keyCode: 27 },
      Backspace: { code: 'Backspace', keyCode: 8 },
      Delete: { code: 'Delete', keyCode: 46 },
      ArrowDown: { code: 'ArrowDown', keyCode: 40 },
      ArrowUp: { code: 'ArrowUp', keyCode: 38 },
      ArrowLeft: { code: 'ArrowLeft', keyCode: 37 },
      ArrowRight: { code: 'ArrowRight', keyCode: 39 },
    };
    const c = codes[key] ?? null;
    const base = c
      ? { code: c.code, key, windowsVirtualKeyCode: c.keyCode, nativeVirtualKeyCode: c.keyCode }
      : { key, text: key };
    await conn.send('Input.dispatchKeyEvent', { type: 'keyDown', ...base });
    await conn.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  }

  /** Poll until a find() query hits, or timeout seconds elapse. */
  async waitfor(query: string, timeoutSec = 20): Promise<string> {
    const start = Date.now();
    while (Date.now() - start < timeoutSec * 1000) {
      try {
        const res = await this.find(query);
        if (!res.includes('NO MATCH') && !res.includes('(no interactive elements')) return res;
      } catch { /* mid-navigation */ }
      await sleep(500);
    }
    return `TIMEOUT: "${query}" not found within ${timeoutSec}s — run tree to inspect the page`;
  }

  recentNetwork(limit = 15): string[] {
    return this.events.slice(-limit).map((e) => {
      const req = (e.params['request'] ?? {}) as { url?: string; method?: string };
      return `${req.method ?? '?'} ${req.url ?? '?'}`;
    });
  }

  async closeSelf(): Promise<void> {
    await closeTarget(this.port, this.info.id);
  }

  async focus(): Promise<void> {
    await activateTarget(this.port, this.info.id);
  }
}

export class Browser {
  constructor(public readonly port: number) {}

  async tabs(): Promise<TargetInfo[]> {
    const all = await listTargets(this.port);
    return all.filter((t) => t.type === 'page');
  }

  async open(url?: string): Promise<Tab> {
    const target = await newTarget(this.port);
    const tab = new Tab(this.port, target, { record: true });
    // Some Chrome builds ignore /json/new's url param -- navigate explicitly.
    if (url && (!target.url || target.url === 'about:blank')) await tab.goto(url);
    else await tab.settle(600, 6000);
    return tab;
  }

  async current(): Promise<Tab> {
    const tabs = await this.tabs();
    if (tabs.length === 0) throw new Error('No open tabs - run: cab launch / cab open <url>');
    // Last-activated heuristic: /json/list order is roughly most-recent-first.
    return new Tab(this.port, tabs[0], { record: true });
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
