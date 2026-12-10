import type { BridgeApi, FrameEvents, Reply } from './protocol';

/**
 * One draw.io engine running in a sandboxed frame. The frame has an opaque origin (no
 * `allow-same-origin`), so it cannot read the app's storage, cookies or DOM; it reaches the app
 * only through the MessageChannel set up here.
 */

type Listener<K extends keyof FrameEvents> = (data: FrameEvents[K]) => void;
type Method = keyof BridgeApi;
type Args<M extends Method> = Parameters<BridgeApi[M]>;
type Result<M extends Method> = ReturnType<BridgeApi[M]>;

export function frameUrl(): string {
  return new URL('diagrams/frame.html', document.baseURI).href;
}

const FRAME_DENIED_FEATURES = [
  'focus-without-user-activation', 'clipboard-read', 'clipboard-write', 'camera', 'microphone', 'geolocation',
  'display-capture', 'fullscreen', 'payment', 'usb', 'serial', 'hid', 'bluetooth',
];

let nextId = 0;

export class EngineFrame {
  readonly element: HTMLIFrameElement;
  readonly ready: Promise<void>;
  private port: MessagePort | null = null;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private listeners = new Map<string, Set<(data: unknown) => void>>();
  private onWindowMessage: (ev: MessageEvent) => void;
  private disposed = false;
  /** True once the engine in the frame has started. */
  started = false;
  /** Called when the frame's document is replaced after the engine started (it navigated itself). */
  onLost: (() => void) | null = null;
  readonly createdAt = performance.now();

  /** Gives the canvas keyboard focus, so arrows, typing and copy and paste reach the engine. */
  focus(): void {
    this.element.focus();
    void this.call('focus').catch(() => {});
  }

  constructor(parent: HTMLElement, opts: { title?: string; className?: string } = {}) {
    const f = document.createElement('iframe');
    f.className = opts.className ?? 'dg-frame';
    f.title = opts.title ?? 'Diagram canvas';
    // Scripts only: no same-origin access, no popups, forms, top navigation, downloads or modals.
    f.setAttribute('sandbox', 'allow-scripts');
    f.setAttribute('referrerpolicy', 'no-referrer');
    // Every feature is denied. Focus: a diagram file must not pull typing away from the app, so only
    // the app moves focus into the frame (`focus()` below); Chromium's default would allow it.
    // Clipboard: copy and paste stay inside the engine. The rest: a diagram needs no devices.
    // A feature the browser does not know logs a console warning (Linux Chromium has no Web
    // Bluetooth), and it has nothing to deny there, so only known features are listed.
    const known = (document as { featurePolicy?: { features(): string[] } }).featurePolicy?.features();
    f.setAttribute('allow', FRAME_DENIED_FEATURES.filter((x) => !known || known.includes(x)).map((x) => `${x} 'none'`).join('; '));
    this.element = f;
    let resolveReady!: () => void;
    let rejectReady!: (e: Error) => void;
    this.ready = new Promise((res, rej) => {
      resolveReady = res;
      rejectReady = rej;
    });
    const timeout = setTimeout(() => rejectReady(new Error('The diagram engine did not start.')), 30_000);
    this.onWindowMessage = (ev) => {
      if (ev.source !== f.contentWindow || this.port || ev.data?.t !== 'hello') return;
      const channel = new MessageChannel();
      this.port = channel.port1;
      this.port.onmessage = (e) => this.onPortMessage(e.data);
      f.contentWindow!.postMessage({ t: 'connect' }, '*', [channel.port2]);
    };
    window.addEventListener('message', this.onWindowMessage);
    this.on('ready', () => {
      clearTimeout(timeout);
      this.started = true;
      f.dataset.ready = '';
      resolveReady();
    });
    // The sandbox cannot stop a frame from navigating itself, and Electron blocks it only in the
    // main process. A second document in the frame is not the engine: it is cut off at once.
    let loads = 0;
    f.addEventListener('load', () => {
      if (++loads < 2 || this.disposed) return;
      this.dispose();
      this.onLost?.();
    });
    f.src = frameUrl();
    parent.appendChild(f);
  }

  private onPortMessage(m: Reply | { t: 'event'; name: string; data: unknown }): void {
    if (m.t === 'reply') {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      if (m.ok) p.resolve(m.value);
      else p.reject(new Error(m.error ?? 'diagram engine error'));
    } else if (m.t === 'event') {
      for (const fn of this.listeners.get(m.name) ?? []) fn(m.data);
    }
  }

  on<K extends keyof FrameEvents>(name: K, fn: Listener<K>): () => void {
    let set = this.listeners.get(name);
    if (!set) this.listeners.set(name, (set = new Set()));
    set.add(fn as (d: unknown) => void);
    return () => set!.delete(fn as (d: unknown) => void);
  }

  call<M extends Method>(method: M, ...args: Args<M>): Promise<Result<M>> {
    if (this.disposed) return Promise.reject(new Error('The diagram was closed.'));
    return this.ready.then(
      () =>
        new Promise<Result<M>>((resolve, reject) => {
          const id = ++nextId;
          this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
          this.port!.postMessage({ t: 'call', id, method, args });
        }),
    );
  }

  /** Moves the frame to another parent without reloading it, where the browser supports that. */
  moveTo(parent: HTMLElement): boolean {
    const move = (parent as unknown as { moveBefore?: (n: Node, ref: Node | null) => void }).moveBefore;
    if (typeof move !== 'function') return false;
    try {
      move.call(parent, this.element, null);
      return true;
    } catch {
      return false;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    window.removeEventListener('message', this.onWindowMessage);
    for (const p of this.pending.values()) p.reject(new Error('The diagram was closed.'));
    this.pending.clear();
    this.port?.close();
    this.element.remove();
  }
}

/**
 * A started engine kept off screen so the next diagram opens without starting one. Created after
 * the first diagram opens, when the browser is idle, and moved into the next view that needs it.
 */
let spare: EngineFrame | null = null;
let spareHost: HTMLElement | null = null;

export function takeSpareEngine(parent: HTMLElement, opts: { startedOnly?: boolean } = {}): EngineFrame | null {
  const s = spare;
  if (!s || (opts.startedOnly && !s.started) || !s.moveTo(parent)) return null;
  spare = null;
  return s;
}

export function prewarmEngine(): void {
  if (spare || typeof document === 'undefined') return;
  const host = (spareHost ??= Object.assign(document.createElement('div'), { className: 'dg-spare' }));
  host.setAttribute('aria-hidden', 'true');
  host.style.cssText = 'position:fixed;left:-10000px;top:0;width:1200px;height:800px;visibility:hidden;pointer-events:none';
  if (!host.isConnected) document.body.appendChild(host);
  if (typeof (host as unknown as { moveBefore?: unknown }).moveBefore !== 'function') return;
  const run = () => {
    if (spare) return;
    const s = (spare = new EngineFrame(host, { title: 'Diagram canvas' }));
    // A spare that cannot start (offline, say) is dropped; the next open starts its own frame.
    s.ready.catch(() => {
      if (spare !== s) return;
      s.dispose();
      spare = null;
    });
  };
  if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 4000 });
  else setTimeout(run, 500);
}

/** Keeps a closing view's frame alive off screen until its last save has read the diagram. */
export function parkEngine(engine: EngineFrame): boolean {
  if (!engine.element.isConnected || typeof document === 'undefined') return false;
  let host = document.querySelector<HTMLElement>('.dg-parked');
  if (!host) {
    host = Object.assign(document.createElement('div'), { className: 'dg-parked' });
    host.setAttribute('aria-hidden', 'true');
    host.style.cssText = 'position:fixed;left:-10000px;top:0;width:1px;height:1px;visibility:hidden;pointer-events:none';
    document.body.appendChild(host);
  }
  return engine.moveTo(host);
}

export function disposeSpareEngine(): void {
  spare?.dispose();
  spare = null;
  spareHost?.remove();
  spareHost = null;
}
