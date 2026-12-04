/**
 * Force layout shared by the Web Worker and the main-thread fallback. `LayoutEngine` runs the
 * typed-array simulation in time-budgeted batches, yields between batches so drag and update
 * messages get through, and posts positions at most once per display frame in buffers that the
 * view hands back ("recycle"), so steady-state ticks allocate nothing.
 */
import { loadLayout, saveLayout, type StoredLayout } from './layoutCache';
import { ForceSim, mulberry32, type SimParams } from './sim';
import { seedPositions } from './seed';
import { mosaicLattice } from '@/features/skin/panes/mosaicLattice';

export interface ForceParams {
  center: number;
  repel: number;
  linkStrength: number;
  linkDistance: number;
}

export type LayoutInMessage =
  | {
      type: 'graph';
      version: number;
      ids: string[];
      links: Uint32Array;
      /** Interleaved x, y per node; NaN for nodes the view has no position for. */
      seeds?: Float32Array;
      /** Interleaved pinned x, y per node; NaN for free nodes. */
      pins?: Float32Array;
      /** Persist the settled layout under this key and start from it next time. */
      cacheKey?: string;
      restorePins?: Float64Array;
      transitionMs?: number;
    }
  | { type: 'forces'; params: ForceParams }
  | { type: 'drag'; index: number; x: number; y: number }
  /** Ends a drag; `pin` keeps the node where it was dropped. */
  | { type: 'release'; index: number; pin?: boolean }
  /** Frees one pinned node, or all with index -1. */
  | { type: 'unpin'; index: number }
  | { type: 'reheat'; alpha?: number }
  | { type: 'pause'; paused: boolean }
  /** Returns a positions buffer from an earlier tick for reuse. */
  | { type: 'recycle'; buffer: ArrayBuffer }
  /**
   * Asks for mosaic tiles (layout option `graphMosaic`) for the current force positions: `groups`
   * is a patch id per node, `degree` its link count. The answer is a `LayoutMosaic`.
   */
  | { type: 'mosaic'; version: number; groups: Int32Array; degree: Uint32Array; cell: number }
  | { type: 'dispose' };

/** Tile centers and sizes (1 or 2 cells) per node, from the force positions at the time of the request. */
export interface LayoutMosaic {
  type: 'mosaic';
  version: number;
  x: Float32Array;
  y: Float32Array;
  size: Uint8Array;
}

export interface LayoutTick {
  type: 'tick';
  version: number;
  /** Interleaved x, y per node. Ownership is transferred; send the buffer back with "recycle". */
  positions: Float32Array;
  alpha: number;
  settled: boolean;
  /** Set on the first tick of a graph and whenever pins change: 1 per pinned node. */
  pinned?: Uint8Array;
  /** How the layout started: "cache" (stored layout, exact), "partial" (some stored or known positions), "fresh". */
  origin?: 'cache' | 'partial' | 'fresh';
  restoring?: boolean;
}

const BATCH_MS = 10;
const POST_MS = 15;
const ALPHA_MIN = 0.001;
/** Settled once the mean node moves less than this many px per tick on a 1000 px fitted view. */
const CALM_PX = 0.012;
const CALM_TICKS = 8;
const SEED = 0x7e55e7a;
/**
 * How long the first frame waits for the stored layout. IndexedDB answers in a few ms when idle but
 * can take hundreds while the app loads its other caches; past this, the seeded positions show
 * first and the stored layout replaces them when it arrives.
 */
const CACHE_WAIT_MS = 24;

export function simParams(p: ForceParams, n: number): SimParams {
  return {
    charge: -p.repel * 18,
    theta: n > 3000 ? 1.1 : 0.9,
    distanceMax: n > 3000 ? 600 : 800,
    linkDistance: p.linkDistance * 0.5,
    linkStrength: p.linkStrength * 0.9,
    gravity: p.center * 0.12,
    velocityDecay: n > 5000 ? 0.5 : 0.42,
  };
}

/** FNV-1a over ids and links: identifies a graph for the layout cache. */
export function graphHash(ids: readonly string[], links: Uint32Array): string {
  let h = 0x811c9dc5;
  for (const id of ids) {
    for (let k = 0; k < id.length; k++) h = Math.imul(h ^ id.charCodeAt(k), 0x01000193);
    h = Math.imul(h ^ 0x1f, 0x01000193);
  }
  let g = 0x811c9dc5 ^ links.length;
  for (let k = 0; k < links.length; k++) g = Math.imul(g ^ links[k], 0x01000193);
  return `${ids.length}:${links.length}:${(h >>> 0).toString(36)}${(g >>> 0).toString(36)}`;
}

const yieldNow: (fn: () => void) => () => void = (() => {
  // setTimeout(0) is clamped to 4 ms after a few nested calls; a message port is not.
  if (typeof MessageChannel !== 'undefined') {
    return (fn) => {
      const ch = new MessageChannel();
      let live = true;
      ch.port1.onmessage = () => {
        ch.port1.close();
        if (live) fn();
      };
      ch.port2.postMessage(0);
      return () => {
        live = false;
        ch.port1.close();
      };
    };
  }
  return (fn) => {
    const t = setTimeout(fn, 0);
    return () => clearTimeout(t);
  };
})();

export class LayoutEngine {
  readonly sim = new ForceSim();
  private ids: string[] = [];
  private byId = new Map<string, number>();
  private version = 0;
  private params: ForceParams = { center: 0.5, repel: 10, linkStrength: 0.6, linkDistance: 160 };
  private sp: SimParams = simParams(this.params, 0);
  private alpha = 0;
  private alphaTarget = 0;
  private alphaDecay = 0.0228;
  private calm = 0;
  private settledPosted = false;
  private cancel: (() => void) | null = null;
  private paused = false;
  private dragging = -1;
  private lastPost = 0;
  private pool: ArrayBuffer[] = [];
  private pinsChanged = false;
  private pinTransition: { start: number; ms: number; nodes: { i: number; x: number; y: number; tx: number; ty: number }[] } | null = null;
  private origin: LayoutTick['origin'] = 'fresh';
  private cacheKey: string | undefined;
  private hash = '';
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private saving: Promise<void> = Promise.resolve();
  private loadToken = 0;
  private disposed = false;
  /** Set while the first frame is out but the stored layout lookup has not answered; no ticks run. */
  private holding = false;
  /** A drag or unpin arrived while holding, so the stored layout must not replace those positions. */
  private touched = false;

  /** `post` also carries `LayoutMosaic` answers, which arrive only after a `mosaic` request. */
  constructor(private post: (msg: LayoutTick, transfer: Transferable[]) => void) {}

  handle(msg: LayoutInMessage): void {
    if (this.disposed) return;
    const sim = this.sim;
    switch (msg.type) {
      case 'graph':
        void this.setGraph(msg);
        break;
      case 'forces':
        this.params = msg.params;
        this.sp = simParams(this.params, sim.n);
        this.reheat(0.35);
        break;
      case 'drag':
        this.finishPinTransition();
        if (msg.index < 0 || msg.index >= sim.n) break;
        this.touched = true;
        this.dragging = msg.index;
        sim.fx[msg.index] = msg.x;
        sim.fy[msg.index] = msg.y;
        this.alphaTarget = 0.25;
        this.reheat(Math.max(this.alpha, 0.25));
        break;
      case 'release':
        if (msg.index >= 0 && msg.index < sim.n) {
          if (!msg.pin) {
            sim.fx[msg.index] = NaN;
            sim.fy[msg.index] = NaN;
          }
          this.pinsChanged = true;
        }
        this.dragging = -1;
        this.alphaTarget = 0;
        this.reheat(this.alpha);
        break;
      case 'unpin':
        this.finishPinTransition();
        this.touched = true;
        if (msg.index < 0) {
          sim.fx.fill(NaN);
          sim.fy.fill(NaN);
        } else if (msg.index < sim.n) {
          sim.fx[msg.index] = NaN;
          sim.fy[msg.index] = NaN;
        }
        this.pinsChanged = true;
        this.reheat(0.2);
        break;
      case 'reheat':
        this.reheat(msg.alpha ?? 0.5);
        break;
      case 'pause':
        this.paused = msg.paused;
        if (this.paused) this.stop();
        else this.schedule();
        break;
      case 'recycle':
        if (msg.buffer.byteLength === sim.n * 8 && this.pool.length < 3) this.pool.push(msg.buffer);
        break;
      case 'mosaic': {
        if (msg.version !== this.version || msg.groups.length !== sim.n) break;
        const nodes = new Array(sim.n);
        for (let i = 0; i < sim.n; i++) nodes[i] = { id: i, x: sim.x[i], y: sim.y[i], group: msg.groups[i], links: msg.degree[i] ?? 0 };
        const out = mosaicLattice(nodes, { cell: msg.cell });
        const answer: LayoutMosaic = { type: 'mosaic', version: msg.version, ...out };
        (this.post as unknown as (m: LayoutMosaic, t: Transferable[]) => void)(answer, [out.x.buffer, out.y.buffer, out.size.buffer]);
        break;
      }
      case 'dispose':
        this.disposed = true;
        this.stop();
        clearTimeout(this.saveTimer);
        if (this.saveTimer !== undefined) this.save();
        break;
    }
  }

  /** Resolves once a pending layout save has been handed to IndexedDB. */
  flush(): Promise<void> {
    return this.saving;
  }

  /** Runs `count` ticks synchronously. For tests and benchmarks. */
  step(count: number): void {
    for (let k = 0; k < count; k++) this.tickOnce();
  }

  get currentAlpha(): number {
    return this.alpha;
  }

  private async setGraph(msg: Extract<LayoutInMessage, { type: 'graph' }>): Promise<void> {
    const token = ++this.loadToken;
    this.stop();
    this.pinTransition = null;
    const { ids, links } = msg;
    const n = ids.length;
    const hash = graphHash(ids, links);
    let stored: StoredLayout | null = null;
    let late: Promise<StoredLayout | null> | null = null;
    let known = 0;
    if (msg.seeds) for (let i = 0; i < n; i++) if (msg.seeds[i * 2] === msg.seeds[i * 2]) known++;
    // A view that already shows most of the graph knows better than the cache.
    if (msg.cacheKey && known < n / 2) {
      const lookup = loadLayout(msg.cacheKey);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const first = await Promise.race([lookup, new Promise<'late'>((r) => (timer = setTimeout(() => r('late'), CACHE_WAIT_MS)))]);
      clearTimeout(timer);
      if (token !== this.loadToken || this.disposed) return;
      if (first === 'late') late = lookup;
      else stored = first;
    }

    const prev = { ids: this.ids, byId: this.byId, x: this.sim.x, y: this.sim.y, fx: this.sim.fx, fy: this.sim.fy };
    const sim = this.sim;
    sim.setNodes(n);
    sim.random = mulberry32(SEED);
    this.sp = simParams(this.params, n);
    this.version = msg.version;
    this.ids = ids;
    this.hash = hash;
    this.cacheKey = msg.cacheKey;
    this.byId = new Map();
    for (let i = 0; i < n; i++) this.byId.set(ids[i], i);
    this.pool = [];
    this.dragging = -1;
    this.alphaTarget = 0;
    this.holding = false;
    this.touched = false;

    const placed = new Uint8Array(n);
    /** Nodes placed by the view's seeds or pins, which a late stored layout leaves alone. */
    const fromView = late ? new Uint8Array(n) : null;
    const exact = !!stored && stored.hash === hash && stored.ids.length === n;
    const storedIndex = stored && !exact ? new Map(stored.ids.map((id, i) => [id, i])) : null;
    for (let i = 0; i < n; i++) {
      let sx = NaN;
      let sy = NaN;
      let px = NaN;
      let py = NaN;
      if (msg.seeds && msg.seeds[i * 2] === msg.seeds[i * 2]) {
        sx = msg.seeds[i * 2];
        sy = msg.seeds[i * 2 + 1];
      } else if (stored) {
        const j = exact ? i : storedIndex!.get(ids[i]);
        if (j !== undefined) {
          sx = stored.pos[j * 2];
          sy = stored.pos[j * 2 + 1];
          if (stored.pins) {
            px = stored.pins[j * 2];
            py = stored.pins[j * 2 + 1];
          }
        }
      } else {
        const j = prev.byId.get(ids[i]);
        if (j !== undefined) {
          sx = prev.x[j];
          sy = prev.y[j];
          px = prev.fx[j];
          py = prev.fy[j];
        }
      }
      if (msg.pins && msg.pins[i * 2] === msg.pins[i * 2]) {
        px = msg.pins[i * 2];
        py = msg.pins[i * 2 + 1];
      }
      if (msg.restorePins) px = py = NaN;
      if (fromView && ((msg.seeds && msg.seeds[i * 2] === msg.seeds[i * 2]) || px === px)) fromView[i] = 1;
      if (sx === sx) {
        sim.x[i] = sx;
        sim.y[i] = sy;
        placed[i] = 1;
      }
      sim.fx[i] = px;
      sim.fy[i] = py;
      if (px === px) {
        sim.x[i] = px;
        sim.y[i] = py;
        placed[i] = 1;
      }
    }
    let fresh = 0;
    for (let i = 0; i < n; i++) if (!placed[i]) fresh++;
    const seededPlaced = late ? placed.slice() : null;
    if (fresh) seedPositions(sim.x, sim.y, placed, links, sim.random);
    if (msg.restorePins) {
      const nodes: NonNullable<LayoutEngine['pinTransition']>['nodes'] = [];
      for (let i = 0; i < n; i++) {
        const x = msg.restorePins[i * 2], y = msg.restorePins[i * 2 + 1];
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        if (fromView) fromView[i] = 1;
        if (seededPlaced) seededPlaced[i] = 1;
        if ((msg.transitionMs ?? 0) > 0 && (sim.x[i] !== x || sim.y[i] !== y)) {
          nodes.push({ i, x: sim.x[i], y: sim.y[i], tx: x, ty: y });
          sim.fx[i] = sim.x[i];
          sim.fy[i] = sim.y[i];
        } else {
          sim.x[i] = sim.fx[i] = x;
          sim.y[i] = sim.fy[i] = y;
        }
      }
      if (nodes.length) this.pinTransition = { start: now(), ms: msg.transitionMs!, nodes };
    }
    sim.setLinks(links);
    this.alphaDecay = n > 5000 ? 0.045 : n > 1500 ? 0.03 : 0.0228;

    if (late) {
      // First frame now from seeds; ticks wait for the lookup so the layout does not run twice.
      this.alpha = 1;
      this.origin = 'fresh';
      this.pinsChanged = true;
      this.calm = 0;
      this.settledPosted = false;
      this.holding = true;
      this.postNow();
      const s = await late;
      if (token !== this.loadToken || this.disposed) return;
      this.holding = false;
      const usable = s && !this.touched ? s : null;
      fresh = usable ? this.applyStored(usable, fromView!, seededPlaced!, links, !!msg.restorePins) : fresh;
      this.start(msg.restorePins ? null : usable, fresh, n);
      return;
    }
    this.start(exact && !msg.restorePins ? stored : null, fresh, n);
  }

  /**
   * Moves the nodes the view did not place to their stored positions, re-seeds the rest beside
   * their neighbors, and returns how many nodes had no position.
   */
  private applyStored(stored: StoredLayout, fromView: Uint8Array, placed: Uint8Array, links: Uint32Array, restorePins = false): number {
    const sim = this.sim;
    const n = sim.n;
    const index = new Map(stored.ids.map((id, i) => [id, i]));
    for (let i = 0; i < n; i++) {
      if (fromView[i]) continue;
      const j = index.get(this.ids[i]);
      if (j === undefined) continue;
      sim.x[i] = stored.pos[j * 2];
      sim.y[i] = stored.pos[j * 2 + 1];
      sim.fx[i] = !restorePins && stored.pins ? stored.pins[j * 2] : NaN;
      sim.fy[i] = !restorePins && stored.pins ? stored.pins[j * 2 + 1] : NaN;
      placed[i] = 1;
    }
    let fresh = 0;
    for (let i = 0; i < n; i++) if (!placed[i]) fresh++;
    if (fresh) seedPositions(sim.x, sim.y, placed, links, sim.random);
    return fresh;
  }

  /** Picks the starting temperature from how much of the layout is known, posts and starts ticking. */
  private start(exactStored: StoredLayout | null, fresh: number, n: number): void {
    const fraction = n ? fresh / n : 0;
    this.pinsChanged = true;
    this.calm = 0;
    this.settledPosted = false;
    const exact = !!exactStored && exactStored.hash === this.hash && exactStored.ids.length === n;
    if (exact && exactStored!.params === JSON.stringify(this.params)) {
      this.origin = 'cache';
      this.alpha = 0;
    } else if (fresh < n) {
      this.origin = 'partial';
      // Nudge: a few new nodes barely disturb the rest; a mostly new graph gets a full start.
      this.alpha = Math.min(1, 0.06 + fraction * 2);
    } else {
      this.origin = 'fresh';
      this.alpha = 1;
    }
    this.postNow();
    this.schedule();
  }

  private reheat(alpha: number): void {
    if (alpha > this.alpha) this.alpha = alpha;
    this.calm = 0;
    this.settledPosted = false;
    this.schedule();
  }

  private get settled(): boolean {
    if (this.pinTransition) return false;
    return this.dragging < 0 && (this.alpha < ALPHA_MIN || this.calm >= CALM_TICKS);
  }

  private stop(): void {
    this.cancel?.();
    this.cancel = null;
  }

  private schedule(): void {
    if (this.cancel || this.paused || this.disposed || this.holding || !this.sim.n) return;
    this.cancel = yieldNow(() => {
      this.cancel = null;
      this.loop();
    });
  }

  private finishPinTransition(): void {
    if (!this.pinTransition) return;
    for (const p of this.pinTransition.nodes) {
      this.sim.fx[p.i] = p.tx;
      this.sim.fy[p.i] = p.ty;
    }
    this.pinTransition = null;
    this.pinsChanged = true;
  }

  private tickOnce(): void {
    const a = this.pinTransition;
    if (a) {
      const t = Math.min(1, (now() - a.start) / a.ms);
      const e = t * t * (3 - 2 * t);
      for (const p of a.nodes) {
        this.sim.fx[p.i] = p.x + (p.tx - p.x) * e;
        this.sim.fy[p.i] = p.y + (p.ty - p.y) * e;
      }
      if (t === 1) this.finishPinTransition();
    }
    this.alpha += (this.alphaTarget - this.alpha) * this.alphaDecay;
    const meanSq = this.sim.tick(this.alpha, this.sp);
    const scale = 1000 / this.extent();
    const rmsPx = Math.sqrt(meanSq) * scale;
    this.calm = rmsPx < CALM_PX && this.alpha < 0.3 ? this.calm + 1 : 0;
  }

  private extent(): number {
    const { x, y, n } = this.sim;
    // A sample is enough for a scale estimate and keeps this off the profile.
    const step = Math.max(1, Math.floor(n / 512));
    let x0 = Infinity;
    let x1 = -Infinity;
    let y0 = Infinity;
    let y1 = -Infinity;
    for (let i = 0; i < n; i += step) {
      if (x[i] < x0) x0 = x[i];
      if (x[i] > x1) x1 = x[i];
      if (y[i] < y0) y0 = y[i];
      if (y[i] > y1) y1 = y[i];
    }
    return Math.max(1, x1 - x0, y1 - y0);
  }

  private loop(): void {
    if (this.paused || this.disposed) return;
    if (this.settled) {
      if (!this.settledPosted) this.postNow();
      return;
    }
    const start = now();
    do this.tickOnce();
    while (!this.settled && now() - start < BATCH_MS);
    if (this.settled || now() - this.lastPost >= POST_MS) this.postNow();
    if (!this.settled) this.schedule();
  }

  private postNow(): void {
    const sim = this.sim;
    const n = sim.n;
    this.lastPost = now();
    const buf = this.pool.pop();
    const out = buf && buf.byteLength === n * 8 ? new Float32Array(buf) : new Float32Array(n * 2);
    const { x, y } = sim;
    for (let i = 0; i < n; i++) {
      out[i * 2] = x[i];
      out[i * 2 + 1] = y[i];
    }
    const settled = this.settled;
    const msg: LayoutTick = { type: 'tick', version: this.version, positions: out, alpha: this.alpha, settled, restoring: !!this.pinTransition };
    if (this.pinsChanged) {
      const pinned = new Uint8Array(n);
      for (let i = 0; i < n; i++) pinned[i] = sim.fx[i] === sim.fx[i] ? 1 : 0;
      msg.pinned = pinned;
      msg.origin = this.origin;
      this.pinsChanged = false;
    }
    if (settled && !this.settledPosted) {
      this.settledPosted = true;
      this.queueSave();
    }
    this.post(msg, [out.buffer]);
  }

  private queueSave(): void {
    if (!this.cacheKey || !this.sim.n) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.save(), 400);
  }

  private save(): void {
    this.saveTimer = undefined;
    const key = this.cacheKey;
    const sim = this.sim;
    if (!key || !sim.n) return;
    const pos = new Float32Array(sim.n * 2);
    let pins: Float32Array | null = null;
    for (let i = 0; i < sim.n; i++) {
      pos[i * 2] = sim.x[i];
      pos[i * 2 + 1] = sim.y[i];
      if (sim.fx[i] === sim.fx[i]) {
        pins ??= new Float32Array(sim.n * 2).fill(NaN);
        pins[i * 2] = sim.fx[i];
        pins[i * 2 + 1] = sim.fy[i];
      }
    }
    this.saving = saveLayout(key, { hash: this.hash, ids: this.ids, pos, pins, params: JSON.stringify(this.params) }).catch(() => undefined);
  }
}

function now(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}
