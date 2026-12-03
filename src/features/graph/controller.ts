import type { ForceParams, LayoutTick } from './layoutCore';
import { createLayoutClient, type LayoutClient } from './layoutClient';
import { NodeKind, nodeRadius, type GraphModel } from './model';
import { Canvas2DRenderer } from './render/canvas2d';
import { LabelLayer } from './render/labels';
import { ColorResolver } from './render/theme';
import { FLAG_DIM, FLAG_HIDDEN, MIN_RADIUS_PX, type Camera, type GraphRenderer, type GraphTheme, type Rgba } from './render/types';
import { WebGLRenderer } from './render/webgl';

export interface DisplayOptions {
  arrows: boolean;
  textFade: number;
  nodeSize: number;
  linkThickness: number;
}

export interface GroupColoring {
  /** CSS colors, one per group. */
  colors: string[];
  /** Group index per node, -1 for none. */
  assign: Int16Array;
}

export interface ControllerHooks {
  onOpen(index: number, ev: MouseEvent): void;
  onMenu(index: number, at: { x: number; y: number }, ev: MouseEvent | null): void;
  /** Called when the background is clicked or tapped. */
  onBackground?(): void;
}

export interface FrameStats {
  renderer: 'webgl2' | 'canvas2d';
  layoutInWorker: boolean;
  frames: number;
  /** Mean and worst main-thread cost of a frame (render plus labels), ms. */
  meanFrameMs: number;
  maxFrameMs: number;
  labels: number;
  alpha: number;
  settled: boolean;
  zoom: number;
}

const GOLDEN = Math.PI * (3 - Math.sqrt(5));

/**
 * Imperative core of a graph view: owns the canvases, renderer, layout worker, camera and
 * pointer interaction. The Solid component feeds it models and options.
 */
export class GraphController {
  readonly el: HTMLDivElement;
  private glCanvas: HTMLCanvasElement;
  private labelCanvas: HTMLCanvasElement;
  private renderer: GraphRenderer;
  private labelLayer: LabelLayer;
  private resolver: ColorResolver;
  private theme: GraphTheme;
  private layout: LayoutClient | null = null;
  private layoutReady: Promise<void>;
  private disposed = false;

  private model: GraphModel | null = null;
  private version = 0;
  private positions: Float32Array<ArrayBufferLike> = new Float32Array(0);
  private radii = new Float32Array(0);
  private colors = new Uint8Array(0);
  private flags = new Uint8Array(0);
  private order = new Uint32Array(0);
  private groups: GroupColoring | null = null;
  private display: DisplayOptions = { arrows: false, textFade: 0, nodeSize: 1, linkThickness: 1 };
  private forces: ForceParams | null = null;
  /** Ids of nodes to emphasize regardless of hover (the local graph's center). */
  private focusId: string | null = null;

  private cam: Camera = { x: 0, y: 0, zoom: 1 };
  private camAnim: { from: Camera; to: Camera; start: number; ms: number } | null = null;
  private zoomAnim: { target: number; sx: number; sy: number } | null = null;
  private autoFit = true;
  private width = 1;
  private height = 1;
  private dpr = 1;

  private hover = -1;
  private emphasized = new Set<number>();
  private pointers = new Map<number, { x: number; y: number }>();
  private press: { id: number; index: number; x: number; y: number; moved: boolean; button: number; pointerType: string; time: number } | null = null;
  private pan: { x: number; y: number } | null = null;
  private pinch: { dist: number; zoom: number; wx: number; wy: number } | null = null;
  private dragOverride: { index: number; x: number; y: number } | null = null;
  private longPress: ReturnType<typeof setTimeout> | undefined;
  private timelapse: { start: number; ms: number; rank: Uint32Array } | null = null;

  private raf = 0;
  private needsFrame = false;
  private alpha = 1;
  private settled = false;
  private stats = { frames: 0, total: 0, max: 0, labels: 0 };
  private cleanups: (() => void)[] = [];

  constructor(private hooks: ControllerHooks, opts: { forceCanvas2D?: boolean } = {}) {
    this.el = document.createElement('div');
    this.el.className = 'gr-stage';
    this.glCanvas = document.createElement('canvas');
    this.glCanvas.className = 'gr-canvas';
    this.labelCanvas = document.createElement('canvas');
    this.labelCanvas.className = 'gr-canvas gr-labels';
    this.el.append(this.glCanvas, this.labelCanvas);
    // Debug override: localStorage "tessera:graph-renderer" = "webgl" (even in software) or "canvas".
    let pref: string | null = null;
    try {
      pref = localStorage.getItem('tessera:graph-renderer');
    } catch {
      pref = null;
    }
    const gl = opts.forceCanvas2D || pref === 'canvas' ? null : WebGLRenderer.create(this.glCanvas, pref === 'webgl');
    if (!gl) {
      // A canvas that once had a WebGL context cannot provide a 2D one.
      const fresh = document.createElement('canvas');
      fresh.className = 'gr-canvas';
      this.glCanvas.replaceWith(fresh);
      this.glCanvas = fresh;
    }
    this.renderer = gl ?? new Canvas2DRenderer(this.glCanvas);
    this.el.dataset.renderer = this.renderer.kind;
    this.labelLayer = new LabelLayer(this.labelCanvas);
    this.resolver = new ColorResolver(this.el);
    this.theme = this.resolver.readTheme();
    this.layoutReady = createLayoutClient((t) => this.onTick(t)).then((client) => {
      if (this.disposed) return client.dispose();
      this.layout = client;
    });
    this.bindEvents();
  }

  /** Call once the element is in the document. */
  attach(): void {
    const ro = new ResizeObserver(() => this.measure());
    ro.observe(this.el);
    this.cleanups.push(() => ro.disconnect());
    // Theme changes arrive as class or style edits on the roots, as theme or snippet stylesheets
    // added to or edited in the head (they load after the class flips), and as OS scheme changes.
    // Re-reading is coalesced to one pass per frame and only recolors when a color changed.
    let themeRaf = 0;
    const queueTheme = () => {
      if (!themeRaf) themeRaf = requestAnimationFrame(() => ((themeRaf = 0), this.refreshTheme()));
    };
    const mo = new MutationObserver(queueTheme);
    mo.observe(document.documentElement, { attributes: true });
    mo.observe(document.head, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['disabled', 'media', 'href'] });
    // Theme and snippet stylesheets live in a container at the end of <body>. Watching that
    // container, not the whole body, keeps editor DOM churn out of the observer.
    const customRoot = new MutationObserver(queueTheme);
    let watched: Element | null = null;
    const watchCustomRoot = () => {
      const root = document.getElementById('tessera-custom-css');
      if (root === watched) return;
      customRoot.disconnect();
      watched = root;
      if (root) customRoot.observe(root, { childList: true, subtree: true, characterData: true, attributes: true });
    };
    const bodyWatch = new MutationObserver(() => {
      watchCustomRoot();
      queueTheme();
    });
    bodyWatch.observe(document.body, { attributes: true, childList: true });
    watchCustomRoot();
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', queueTheme);
    this.cleanups.push(() => {
      mo.disconnect();
      customRoot.disconnect();
      bodyWatch.disconnect();
      mq.removeEventListener('change', queueTheme);
      cancelAnimationFrame(themeRaf);
    });
    const vis = () => this.layout?.send({ type: 'pause', paused: document.hidden });
    document.addEventListener('visibilitychange', vis);
    this.cleanups.push(() => document.removeEventListener('visibilitychange', vis));
    this.measure();
    this.refreshTheme();
  }

  private measure(): void {
    const r = this.el.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    if (r.width === this.width && r.height === this.height && dpr === this.dpr) return;
    this.width = Math.max(1, r.width);
    this.height = Math.max(1, r.height);
    this.dpr = dpr;
    this.renderer.resize(this.width, this.height, dpr);
    this.labelLayer.resize(this.width, this.height, dpr);
    this.layout?.send({ type: 'pause', paused: r.width === 0 || r.height === 0 || document.hidden });
    if (this.autoFit) this.fit(false);
    this.request();
  }

  refreshTheme(): void {
    const next = this.resolver.readTheme();
    if (JSON.stringify(next) === JSON.stringify(this.theme)) return;
    this.theme = next;
    this.recolor();
    this.request();
  }

  /** Colors the renderers currently draw with, for tests. */
  get currentTheme(): GraphTheme {
    return this.theme;
  }

  // ---- data ----

  setModel(model: GraphModel, groups: GroupColoring | null): void {
    const prev = this.model;
    const prevPos = this.positions;
    const n = model.ids.length;
    const pos = new Float32Array(n * 2);
    let placed = 0;
    const known = new Uint8Array(n);
    if (prev) {
      for (let i = 0; i < n; i++) {
        const j = prev.index.get(model.ids[i]);
        if (j !== undefined && j * 2 < prevPos.length) {
          pos[i * 2] = prevPos[j * 2];
          pos[i * 2 + 1] = prevPos[j * 2 + 1];
          known[i] = 1;
          placed++;
        }
      }
    }
    if (placed) {
      // Unknown nodes start beside a known neighbor.
      for (let k = 0; k < model.links.length; k += 2) {
        for (const [a, b] of [[model.links[k], model.links[k + 1]], [model.links[k + 1], model.links[k]]]) {
          if (!known[a] && known[b] === 1) {
            const ang = Math.random() * Math.PI * 2;
            pos[a * 2] = pos[b * 2] + Math.cos(ang) * 30;
            pos[a * 2 + 1] = pos[b * 2 + 1] + Math.sin(ang) * 30;
            known[a] = 2;
          }
        }
      }
    }
    // Everything else gets d3's phyllotaxis seed, scaled so first frames are already readable.
    let s = 0;
    for (let i = 0; i < n; i++) {
      if (known[i]) continue;
      const r = 14 * Math.sqrt(0.5 + s);
      const a = s * GOLDEN;
      pos[i * 2] = r * Math.cos(a);
      pos[i * 2 + 1] = r * Math.sin(a);
      s++;
    }
    if (!prev || placed === 0) this.autoFit = true;
    this.model = model;
    this.positions = pos;
    this.groups = groups;
    this.version++;
    this.flags = new Uint8Array(n);
    this.order = Uint32Array.from({ length: n }, (_, i) => i).sort((a, b) => model.degree[b] - model.degree[a]);
    this.hover = -1;
    this.emphasized.clear();
    this.press = null;
    this.dragOverride = null;
    this.timelapse = null;
    this.renderer.setTopology(n, model.links);
    this.restyle();
    this.renderer.setPositions(pos);
    this.applyFlags();
    this.settled = false;
    const seeds = pos.slice();
    void this.layoutReady.then(() => {
      if (this.forces) this.layout?.send({ type: 'forces', params: this.forces });
      this.layout?.send({ type: 'graph', version: this.version, ids: model.ids, links: model.links, seeds }, [seeds.buffer]);
    });
    if (this.autoFit) this.fit(false);
    this.request();
  }

  setGroups(groups: GroupColoring | null): void {
    this.groups = groups;
    this.recolor();
  }

  setDisplay(d: DisplayOptions): void {
    const sizeChanged = d.nodeSize !== this.display.nodeSize;
    this.display = { ...d };
    if (sizeChanged) this.restyle();
    this.request();
  }

  setForces(f: ForceParams): void {
    this.forces = { ...f };
    this.layout?.send({ type: 'forces', params: this.forces });
  }

  setFocus(id: string | null): void {
    this.focusId = id;
    this.recolor();
  }

  private restyle(): void {
    const m = this.model;
    if (!m) return;
    const n = m.ids.length;
    this.radii = new Float32Array(n);
    for (let i = 0; i < n; i++) this.radii[i] = nodeRadius(m.degree[i], this.display.nodeSize) * (m.kinds[i] === NodeKind.Tag ? 0.9 : 1);
    this.recolor();
  }

  private recolor(): void {
    const m = this.model;
    if (!m) return;
    const n = m.ids.length;
    const t = this.theme;
    const kindColor: Rgba[] = [t.note, t.attachment, t.unresolved, t.tag];
    const groupColors = (this.groups?.colors ?? []).map((c) => this.resolver.parse(c));
    const colors = new Uint8Array(n * 4);
    const focus = this.focusId ? m.index.get(this.focusId) : undefined;
    for (let i = 0; i < n; i++) {
      const g = this.groups?.assign[i] ?? -1;
      let c = (g >= 0 && groupColors[g]) || kindColor[m.kinds[i]] || t.note;
      if (i === focus) c = t.accent;
      colors[i * 4] = Math.round(c[0] * 255);
      colors[i * 4 + 1] = Math.round(c[1] * 255);
      colors[i * 4 + 2] = Math.round(c[2] * 255);
      colors[i * 4 + 3] = Math.round(c[3] * 255);
    }
    this.colors = colors;
    this.renderer.setNodeStyle(this.radii, colors);
    this.el.style.setProperty('--gr-resolved-bg', `rgba(${t.bg.map((v, k) => (k < 3 ? Math.round(v * 255) : v)).join(',')})`);
    this.request();
  }

  private applyFlags(): void {
    const n = this.flags.length;
    const f = this.flags;
    const dim = this.hover >= 0;
    const tl = this.timelapse;
    let visible = n;
    if (tl) {
      const p = Math.min(1, (performance.now() - tl.start) / tl.ms);
      visible = Math.floor(p * p * n + (p >= 1 ? n : 0));
    }
    for (let i = 0; i < n; i++) {
      let v = 0;
      if (dim && i !== this.hover && !this.emphasized.has(i)) v |= FLAG_DIM;
      if (tl && tl.rank[i] >= visible) v |= FLAG_HIDDEN;
      f[i] = v;
    }
    this.renderer.setFlags(f);
  }

  private onTick(t: LayoutTick): void {
    this.alpha = t.alpha;
    this.settled = t.settled;
    if (t.version !== this.version || t.positions.length !== this.positions.length) return;
    this.positions = t.positions;
    const d = this.dragOverride;
    if (d) {
      this.positions[d.index * 2] = d.x;
      this.positions[d.index * 2 + 1] = d.y;
    }
    this.renderer.setPositions(this.positions);
    if (this.autoFit && !this.camAnim) this.fit(false);
    this.request();
  }

  // ---- camera ----

  private bounds(): { x0: number; y0: number; x1: number; y1: number } | null {
    const n = this.flags.length;
    if (!n) return null;
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (let i = 0; i < n; i++) {
      if (this.flags[i] & FLAG_HIDDEN) continue;
      const x = this.positions[i * 2];
      const y = this.positions[i * 2 + 1];
      const r = this.radii[i] ?? 4;
      if (x - r < x0) x0 = x - r;
      if (y - r < y0) y0 = y - r;
      if (x + r > x1) x1 = x + r;
      if (y + r > y1) y1 = y + r;
    }
    return x0 === Infinity ? null : { x0, y0, x1, y1 };
  }

  /** Zooms so every node is visible. */
  fit(animate = true): void {
    const b = this.bounds();
    if (!b) return;
    const pad = Math.min(80, Math.min(this.width, this.height) * 0.12);
    const zoom = Math.min(4, Math.max(0.02, Math.min((this.width - pad * 2) / Math.max(1, b.x1 - b.x0), (this.height - pad * 2) / Math.max(1, b.y1 - b.y0))));
    const to = { x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2, zoom };
    if (animate) this.animateTo(to);
    else this.cam = to;
    this.request();
  }

  /** Centers a node with a pleasant zoom. */
  focusNode(id: string): void {
    const i = this.model?.index.get(id);
    if (i === undefined) return;
    this.autoFit = false;
    this.animateTo({ x: this.positions[i * 2], y: this.positions[i * 2 + 1], zoom: Math.max(this.cam.zoom, 1.2) });
  }

  zoomBy(factor: number): void {
    this.autoFit = false;
    this.zoomAt(this.width / 2, this.height / 2, factor, true);
  }

  private animateTo(to: Camera, ms = 380): void {
    this.zoomAnim = null;
    this.camAnim = { from: { ...this.cam }, to, start: performance.now(), ms };
    this.request();
  }

  private zoomAt(sx: number, sy: number, factor: number, smooth: boolean): void {
    this.camAnim = null;
    const base = this.zoomAnim ? this.zoomAnim.target : this.cam.zoom;
    const target = Math.min(8, Math.max(0.02, base * factor));
    if (!smooth) {
      this.zoomAnim = null;
      this.applyZoom(sx, sy, target);
    } else {
      this.zoomAnim = { target, sx, sy };
    }
    this.request();
  }

  private applyZoom(sx: number, sy: number, z: number): void {
    const wx = this.cam.x + (sx - this.width / 2) / this.cam.zoom;
    const wy = this.cam.y + (sy - this.height / 2) / this.cam.zoom;
    this.cam.zoom = z;
    this.cam.x = wx - (sx - this.width / 2) / z;
    this.cam.y = wy - (sy - this.height / 2) / z;
  }

  private screenToWorld(sx: number, sy: number): [number, number] {
    return [this.cam.x + (sx - this.width / 2) / this.cam.zoom, this.cam.y + (sy - this.height / 2) / this.cam.zoom];
  }

  // ---- interaction ----

  private pick(sx: number, sy: number, touch = false): number {
    const n = this.flags.length;
    if (!n) return -1;
    const [wx, wy] = this.screenToWorld(sx, sy);
    const z = this.cam.zoom;
    const slop = touch ? 10 : 4;
    let best = -1;
    let bestD = Infinity;
    const pos = this.positions;
    for (let i = 0; i < n; i++) {
      if (this.flags[i] & FLAG_HIDDEN) continue;
      const dx = pos[i * 2] - wx;
      const dy = pos[i * 2 + 1] - wy;
      const r = Math.max(this.radii[i], MIN_RADIUS_PX / z) + slop / z;
      const d2 = dx * dx + dy * dy;
      if (d2 <= r * r && d2 < bestD) {
        bestD = d2;
        best = i;
      }
    }
    return best;
  }

  private setHover(i: number): void {
    if (i === this.hover) return;
    this.hover = i;
    this.emphasized.clear();
    const m = this.model;
    if (i >= 0 && m) {
      for (let k = 0; k < m.links.length; k += 2) {
        if (m.links[k] === i) this.emphasized.add(m.links[k + 1]);
        else if (m.links[k + 1] === i) this.emphasized.add(m.links[k]);
      }
    }
    this.el.classList.toggle('is-hovering-node', i >= 0);
    this.applyFlags();
    this.request();
  }

  private local(e: { clientX: number; clientY: number }): [number, number] {
    const r = this.el.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  private bindEvents(): void {
    const el = this.labelCanvas;
    const on = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void, opts?: AddEventListenerOptions) => {
      el.addEventListener(type, fn as EventListener, opts);
      this.cleanups.push(() => el.removeEventListener(type, fn as EventListener, opts));
    };

    on('pointerdown', (e) => {
      const [x, y] = this.local(e);
      this.pointers.set(e.pointerId, { x, y });
      el.setPointerCapture(e.pointerId);
      this.autoFit = false;
      this.camAnim = null;
      if (this.pointers.size === 2) {
        this.cancelPress();
        const [a, b] = [...this.pointers.values()];
        const [wx, wy] = this.screenToWorld((a.x + b.x) / 2, (a.y + b.y) / 2);
        this.pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y), zoom: this.cam.zoom, wx, wy };
        this.pan = null;
        return;
      }
      if (this.pointers.size > 2) return;
      const index = this.pick(x, y, e.pointerType !== 'mouse');
      this.press = { id: e.pointerId, index, x, y, moved: false, button: e.button, pointerType: e.pointerType, time: performance.now() };
      if (index < 0 || e.button === 1) this.pan = { x, y };
      if (index >= 0 && e.pointerType !== 'mouse') {
        this.setHover(index);
        clearTimeout(this.longPress);
        this.longPress = setTimeout(() => {
          const p = this.press;
          if (!p || p.moved) return;
          this.press = null;
          navigator.vibrate?.(8);
          const r = this.el.getBoundingClientRect();
          this.hooks.onMenu(index, { x: r.left + x, y: r.top + y }, null);
        }, 500);
      }
    });

    on('pointermove', (e) => {
      const [x, y] = this.local(e);
      if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, { x, y });
      if (this.pinch && this.pointers.size >= 2) {
        const [a, b] = [...this.pointers.values()];
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        const z = Math.min(8, Math.max(0.02, (this.pinch.zoom * dist) / Math.max(1, this.pinch.dist)));
        const cx = (a.x + b.x) / 2;
        const cy = (a.y + b.y) / 2;
        this.cam.zoom = z;
        this.cam.x = this.pinch.wx - (cx - this.width / 2) / z;
        this.cam.y = this.pinch.wy - (cy - this.height / 2) / z;
        this.request();
        return;
      }
      const p = this.press;
      if (p && p.id === e.pointerId) {
        const dist = Math.hypot(x - p.x, y - p.y);
        if (!p.moved && dist > (p.pointerType === 'mouse' ? 3 : 8)) {
          p.moved = true;
          clearTimeout(this.longPress);
          if (p.index >= 0 && p.button === 0) this.el.classList.add('is-dragging');
        }
        if (!p.moved) return;
        if (p.index >= 0 && p.button === 0 && !this.pan) {
          const [wx, wy] = this.screenToWorld(x, y);
          this.dragOverride = { index: p.index, x: wx, y: wy };
          this.positions[p.index * 2] = wx;
          this.positions[p.index * 2 + 1] = wy;
          this.renderer.setPositions(this.positions);
          this.layout?.send({ type: 'drag', index: p.index, x: wx, y: wy });
          this.setHover(p.index);
          this.request();
          return;
        }
        if (this.pan) {
          this.cam.x -= (x - this.pan.x) / this.cam.zoom;
          this.cam.y -= (y - this.pan.y) / this.cam.zoom;
          this.pan = { x, y };
          this.el.classList.add('is-panning');
          this.request();
        }
        return;
      }
      if (e.pointerType === 'mouse' && !this.pan) {
        const i = this.pick(x, y);
        this.setHover(i);
        el.style.cursor = i >= 0 ? 'pointer' : '';
      }
    });

    const end = (e: PointerEvent, cancelled: boolean) => {
      this.pointers.delete(e.pointerId);
      if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
      if (this.pinch) {
        if (this.pointers.size < 2) this.pinch = null;
        if (this.pointers.size === 1) {
          const [only] = [...this.pointers.values()];
          this.pan = { ...only };
        }
        return;
      }
      clearTimeout(this.longPress);
      const p = this.press;
      this.press = null;
      this.pan = null;
      this.el.classList.remove('is-panning', 'is-dragging');
      if (!p || p.id !== e.pointerId) return;
      if (this.dragOverride) {
        this.layout?.send({ type: 'release', index: this.dragOverride.index });
        this.dragOverride = null;
      }
      if (cancelled || p.moved) {
        if (e.pointerType !== 'mouse') this.setHover(-1);
        return;
      }
      if (p.button !== 0) return;
      if (p.index >= 0) this.hooks.onOpen(p.index, e);
      else {
        this.setHover(-1);
        this.hooks.onBackground?.();
      }
      if (e.pointerType !== 'mouse') setTimeout(() => this.setHover(-1), 250);
    };
    on('pointerup', (e) => end(e, false));
    on('pointercancel', (e) => end(e, true));
    on('pointerleave', (e) => {
      if (e.pointerType === 'mouse' && !this.press) this.setHover(-1);
    });

    on(
      'wheel',
      (e) => {
        e.preventDefault();
        this.autoFit = false;
        const [x, y] = this.local(e);
        const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.height : 1;
        const dy = e.deltaY * unit;
        // Pinch gestures arrive as ctrl+wheel with small deltas; scale them up.
        const k = e.ctrlKey ? 0.012 : 0.0018;
        const factor = Math.exp(-dy * k);
        this.zoomAt(x, y, factor, !e.ctrlKey && Math.abs(dy) >= 40);
      },
      { passive: false },
    );

    on('contextmenu', (e) => {
      e.preventDefault();
      const [x, y] = this.local(e);
      const i = this.pick(x, y);
      if (i >= 0) this.hooks.onMenu(i, { x: e.clientX, y: e.clientY }, e);
    });

    // Safari pinch on trackpads and iOS.
    const gesture = (e: Event) => e.preventDefault();
    on('gesturestart' as keyof HTMLElementEventMap, gesture);
  }

  private cancelPress(): void {
    clearTimeout(this.longPress);
    if (this.dragOverride) {
      this.layout?.send({ type: 'release', index: this.dragOverride.index });
      this.dragOverride = null;
    }
    this.press = null;
  }

  // ---- timelapse ----

  /** Replays the vault's growth: nodes appear in order of creation time. */
  playTimelapse(ms = 6000): void {
    const m = this.model;
    if (!m) return;
    const n = m.ids.length;
    const idx = Uint32Array.from({ length: n }, (_, i) => i).sort((a, b) => m.ctimes[a] - m.ctimes[b]);
    const rank = new Uint32Array(n);
    for (let k = 0; k < n; k++) rank[idx[k]] = k;
    this.timelapse = { start: performance.now(), ms: Math.min(ms, 1500 + n * 4), rank };
    this.layout?.send({ type: 'reheat', alpha: 0.4 });
    this.request();
  }

  get isTimelapsePlaying(): boolean {
    return this.timelapse !== null;
  }

  // ---- frame loop ----

  request(): void {
    this.needsFrame = true;
    if (!this.raf && !this.disposed) this.raf = requestAnimationFrame(() => this.frame());
  }

  private frame(): void {
    this.raf = 0;
    if (!this.needsFrame || this.disposed) return;
    this.needsFrame = false;
    const t0 = performance.now();
    let again = false;
    if (this.camAnim) {
      const a = this.camAnim;
      const p = Math.min(1, (t0 - a.start) / a.ms);
      const e = 1 - Math.pow(1 - p, 3);
      const lz = Math.log(a.from.zoom) + (Math.log(a.to.zoom) - Math.log(a.from.zoom)) * e;
      this.cam = { x: a.from.x + (a.to.x - a.from.x) * e, y: a.from.y + (a.to.y - a.from.y) * e, zoom: Math.exp(lz) };
      if (p >= 1) this.camAnim = null;
      else again = true;
    }
    if (this.zoomAnim) {
      const z = this.zoomAnim;
      const cur = Math.log(this.cam.zoom);
      const tgt = Math.log(z.target);
      const next = Math.abs(tgt - cur) < 0.002 ? tgt : cur + (tgt - cur) * 0.32;
      this.applyZoom(z.sx, z.sy, Math.exp(next));
      if (next === tgt) this.zoomAnim = null;
      else again = true;
    }
    if (this.timelapse) {
      this.applyFlags();
      if (performance.now() - this.timelapse.start >= this.timelapse.ms) {
        this.timelapse = null;
        this.applyFlags();
      } else again = true;
    }
    const m = this.model;
    const lineWidthPx = this.display.linkThickness * Math.min(1.6, Math.max(0.45, Math.sqrt(this.cam.zoom)));
    this.renderer.render(this.cam, { arrows: this.display.arrows, lineWidthPx, hover: this.hover, dimming: this.hover >= 0, theme: this.theme });
    this.stats.labels = m
      ? this.labelLayer.render(
          this.cam,
          { labels: m.labels, order: this.order, positions: this.positions, radii: this.radii, flags: this.flags, hover: this.hover, emphasized: this.emphasized, textFade: this.display.textFade },
          this.theme,
        )
      : 0;
    const dt = performance.now() - t0;
    this.stats.frames++;
    this.stats.total += dt;
    this.stats.max = Math.max(this.stats.max, dt);
    if (again) this.request();
  }

  getStats(reset = false): FrameStats {
    const s = this.stats;
    const out: FrameStats = {
      renderer: this.renderer.kind,
      layoutInWorker: this.layout?.inWorker ?? false,
      frames: s.frames,
      meanFrameMs: s.frames ? s.total / s.frames : 0,
      maxFrameMs: s.max,
      labels: s.labels,
      alpha: this.alpha,
      settled: this.settled,
      zoom: this.cam.zoom,
    };
    if (reset) this.stats = { frames: 0, total: 0, max: 0, labels: s.labels };
    return out;
  }

  get rendererKind(): 'webgl2' | 'canvas2d' {
    return this.renderer.kind;
  }

  /** Viewport coordinates of a node's center, relative to the stage. */
  screenPosition(id: string): { x: number; y: number } | null {
    const i = this.model?.index.get(id);
    if (i === undefined) return null;
    return {
      x: (this.positions[i * 2] - this.cam.x) * this.cam.zoom + this.width / 2,
      y: (this.positions[i * 2 + 1] - this.cam.y) * this.cam.zoom + this.height / 2,
    };
  }

  idAt(index: number): string | undefined {
    return this.model?.ids[index];
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    clearTimeout(this.longPress);
    for (const c of this.cleanups) c();
    this.layout?.dispose();
    this.renderer.dispose();
    this.resolver.dispose();
    this.el.remove();
  }
}
