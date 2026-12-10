import { createEffect, createRoot, on } from 'solid-js';
import type { GraphLayout } from './presets';
import type { ForceParams, LayoutMosaic, LayoutTick } from './layoutCore';
import { createLayoutClient, type LayoutClient } from './layoutClient';
import { degreeRanks, NodeKind, nodeRadius, type GraphModel } from './model';
import { Canvas2DRenderer } from './render/canvas2d';
import { LabelLayer } from './render/labels';
import { ColorResolver } from './render/theme';
import { linkTypeSlot } from '@/core/metadata/linkTypes';
import { DIAMOND_HALF, FLAG_DIAGRAM, FLAG_HIDDEN, FLAG_HIGHLIGHT, FLAG_PINNED, LINK_PALETTE_SLOTS, screenRadius, SQUARE_HALF, type Camera, type GraphRenderer, type GraphTheme, type Rgba } from './render/types';
import { WebGLRenderer } from './render/webgl';
import { adjacency } from './seed';
import { placeCaptions, type CaptionAnchor, type PlacedCaption } from './captionLayout';
import { NodeScreenGrid } from './nodeScreenGrid';
import { SpatialGrid } from './spatial';
import { layoutValue, watchLayout } from '@/core/skin/layout';
import { glazeAssignments } from '@/features/skin/panes/folderColorState';
import { folderColorIndex, topFolder } from '@/features/skin/panes/glaze';
import '@/features/skin/panes/panes.css';

/** Lattice cell of the mosaic in world units, and the share of a cell a tile covers (the rest is grout). */
const MOSAIC_CELL = 18;

/** A folder caption anchored at a world point; `dx, dy` is the direction in which it steps away from the cluster. */
interface CaptionItem {
  text: string;
  x: number;
  y: number;
  dx: number;
  dy: number;
  /** Top edge of the cluster in world units (mosaic), where the active note's label can sit. */
  top: number;
  /** Notes in the cluster; larger clusters place their caption first. */
  count: number;
}

interface RingGeometry {
  cx: number;
  cy: number;
  rings: { r: number; text: string; x: number; y: number }[];
  labels: { x0: number; y0: number; x1: number; y1: number }[];
}
const MOSAIC_FILL = 0.84;
const MOSAIC_MS = 650;
const css = (c: Rgba) => `rgba(${Math.round(c[0] * 255)},${Math.round(c[1] * 255)},${Math.round(c[2] * 255)},${c[3]})`;

/** The settle duration token in ms, so a skin can pace the mosaic like its other settling motion. */
function settleMs(el: Element): number {
  const v = getComputedStyle(el).getPropertyValue('--duration-settle').trim();
  const n = parseFloat(v);
  if (!Number.isFinite(n)) return MOSAIC_MS;
  return v.endsWith('ms') ? n : v.endsWith('s') ? n * 1000 : MOSAIC_MS;
}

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
  /** Called when the layout starts or stops moving. */
  onSettledChange?(settled: boolean): void;
  /** Called when the mosaic ends without being asked, such as when the graph changes under it. */
  onMosaicChange?(on: boolean): void;
  onLayoutChange?(): void;
}

export interface FrameStats {
  renderer: 'webgl2' | 'canvas2d';
  /** GPU name reported by WebGL, empty for the 2D canvas. */
  gpu: string;
  layoutInWorker: boolean;
  frames: number;
  /** Mean and worst main-thread cost of a frame (render plus labels), ms. */
  meanFrameMs: number;
  maxFrameMs: number;
  labels: number;
  alpha: number;
  settled: boolean;
  zoom: number;
  /** performance.now() of the first frame drawn with layout positions of the current graph. */
  firstLayoutFrameAt: number;
  /** performance.now() when the current graph settled, 0 while moving. */
  settledAt: number;
  /** How the current layout started: from the stored layout, partly known positions or fresh. */
  layoutOrigin: string;
  /** Share of links drawn in the last frame (level of detail). */
  linkFraction: number;
  /** Worst time spent in the renderer's draw calls and in the label layer, ms. */
  maxRenderMs: number;
  maxLabelsMs: number;
}

const ENTER_MS = 650;
/** Links are thinned out beyond this many view areas of estimated coverage. */
const LINK_COVERAGE_BUDGET = 12;
const DIM_MS = 110;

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
  private layoutTarget?: GraphLayout;
  private capturedPins: GraphLayout['pins'] | null = null;
  private layout: LayoutClient | null = null;
  private layoutReady: Promise<void>;
  private disposed = false;

  private model: GraphModel | null = null;
  /** A model sent to the layout whose first positions have not arrived; the old one stays on screen. */
  private pending: { model: GraphModel; groups: GroupColoring | null; version: number } | null = null;
  private version = 0;
  private positions: Float32Array<ArrayBufferLike> = new Float32Array(0);
  private posStamp = 0;
  private radii = new Float32Array(0);
  private enterOrder = new Float32Array(0);
  private flags = new Uint8Array(0);
  private order = new Uint32Array(0);
  private adj: { start: Uint32Array; list: Uint32Array } = { start: new Uint32Array(1), list: new Uint32Array(0) };
  private grid = new SpatialGrid();
  private groups: GroupColoring | null = null;
  private display: DisplayOptions = { arrows: false, textFade: 0, nodeSize: 1, linkThickness: 1 };
  private forces: ForceParams | null = null;
  /** The local graph's center, drawn in the accent color. */
  private focusId: string | null = null;
  /** The active note, drawn with an accent ring. */
  private selectedId: string | null = null;
  private selected = -1;
  /** The last active note, kept while the graph itself has focus; marked in square and ring styles. */
  private activeId: string | null = null;
  /** Dragged nodes stay where they are dropped. */
  pinOnDrag = true;
  /** Layout option `graphNodes: square`. */
  private square = false;
  /** Layout option `graphNodes: ring`. */
  private hollow = false;
  private captionCache: { stamp: number; mosaic: boolean; items: CaptionItem[] } | null = null;
  private captionWidths = new Map<string, number>();
  private captionStyle = '';
  /** Links of the active note: far node and link-type slot per link; rebuilt when the model or the note changes. */
  private activeLinkCache: { model: GraphModel; active: number; far: Uint32Array; slots: Uint8Array } | null = null;
  /** Mosaic patch of each node, as sent to the layout. */
  private mosaicGroups: Int32Array | null = null;
  /** Layout option `graphRings: on`: range rings around the local graph's center. */
  private rings = false;
  /**
   * Mosaic state (layout option `graphMosaic`): the force positions kept aside while nodes sit on
   * the lattice, the lattice targets and radii once the worker answers, and the running animation.
   */
  private mosaic: { force: Float32Array; target: Float32Array | null; radii: Float32Array | null; from: Float32Array; start: number; dir: 1 | -1; ms: number } | null = null;
  /** Link depth from the focus node per node (255 beyond depth 3 or unreachable), built on demand. */
  private depthOf: Uint8Array | null = null;

  private cam: Camera = { x: 0, y: 0, zoom: 1 };
  private camAnim: { from: Camera; to: Camera; start: number; ms: number } | null = null;
  private zoomAnim: { target: number; sx: number; sy: number } | null = null;
  private autoFit = true;
  private width = 1;
  private height = 1;
  private hasArea = true;
  private dpr = 1;
  private layoutArea = 1;
  /** Mean link length in world units, from a sample. */
  private meanLinkLength = 0;
  private hoverPairs = new Uint32Array(64);
  private hoverTypes = new Uint8Array(64);
  /** Palette slot of each typed link, keyed by both orientations of its node pair. */
  private typedPairs = new Map<number, number>();
  private hiddenTypes = new Set<string>();
  private palette = new Float32Array(LINK_PALETTE_SLOTS * 4);

  /** Node under the pointer, -1 for none. */
  private hover = -1;
  /** Node whose neighborhood is highlighted; outlives `hover` while the highlight fades out. */
  private shown = -1;
  private dim = 0;
  private enterStart = 0;
  private lastFrame = 0;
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
  private origin = '';
  private firstLayoutFrameAt = 0;
  private settledAt = 0;
  private lastLinkFraction = 1;
  private awaitingFirstFrame = false;
  private stats = { frames: 0, total: 0, max: 0, labels: 0, maxRender: 0, maxLabels: 0 };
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
      this.updateLayoutPause();
    });
    this.bindEvents();
    this.cleanups.push(
      watchLayout('graphNodes', (v) => {
        this.square = v === 'square';
        this.hollow = v === 'ring';
        // Only the option's value marks the stage, so the default graph keeps today's DOM.
        if (v !== 'circle') this.el.dataset.nodes = v;
        else delete this.el.dataset.nodes;
        this.recolor();
      }),
      watchLayout('folderColor', () => this.recolor()),
      createRoot((dispose) => {
        createEffect(on(glazeAssignments, () => this.recolor()));
        return dispose;
      }),
      watchLayout('graphRings', (v) => {
        this.rings = v === 'on';
        this.depthOf = null;
        this.request();
      }),
    );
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
    const vis = () => this.updateLayoutPause();
    document.addEventListener('visibilitychange', vis);
    this.cleanups.push(() => document.removeEventListener('visibilitychange', vis));
    this.measure();
    this.refreshTheme();
  }

  private measure(): void {
    const r = this.el.getBoundingClientRect();
    this.hasArea = r.width > 0 && r.height > 0;
    this.updateLayoutPause();
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    if (r.width === this.width && r.height === this.height && dpr === this.dpr) return;
    this.width = Math.max(1, r.width);
    this.height = Math.max(1, r.height);
    this.dpr = dpr;
    this.renderer.resize(this.width, this.height, dpr);
    this.labelLayer.resize(this.width, this.height, dpr);
    if (this.autoFit) this.fit(false);
    this.request();
  }

  private updateLayoutPause(): void {
    this.layout?.send({ type: 'pause', paused: !!this.mosaic || !this.hasArea || document.hidden });
  }

  refreshTheme(): void {
    const next = this.resolver.readTheme();
    if (JSON.stringify(next) === JSON.stringify(this.theme)) return;
    const prev = this.theme;
    this.theme = next;
    const resized = next.nodeBase !== prev.nodeBase || next.nodeSpread !== prev.nodeSpread || next.nodeRank !== prev.nodeRank;
    if (resized && !this.mosaic) this.restyle();
    else this.recolor();
    this.request();
  }

  /** Colors the renderers currently draw with, for tests. */
  get currentTheme(): GraphTheme {
    return this.theme;
  }

  // ---- data ----

  /**
   * Shows a new graph. Nodes already on screen keep their positions; the rest are placed by the
   * layout (from its stored layout when `cacheKey` is given). The current graph stays on screen
   * until the layout answers, so updates never flash.
   */
  setModel(model: GraphModel, groups: GroupColoring | null, opts: { cacheKey?: string; layout?: GraphLayout } = {}): void {
    this.layoutTarget = opts.layout;
    this.capturedPins = null;
    const n = model.ids.length;
    const prev = this.model;
    const seeds = new Float32Array(n * 2).fill(NaN);
    const pins = new Float32Array(n * 2).fill(NaN);
    const targets = opts.layout ? new Float64Array(n * 2).fill(NaN) : undefined;
    if (targets) for (const pin of opts.layout!.pins) {
      const i = model.index.get(pin.id);
      if (i === undefined) continue;
      targets[i * 2] = pin.x;
      targets[i * 2 + 1] = pin.y;
    }
    let known = 0;
    // While the mosaic shows, the force positions are the ones the layout should continue from.
    const from = this.mosaic?.force ?? this.positions;
    if (prev && from.length === prev.ids.length * 2) {
      for (let i = 0; i < n; i++) {
        const j = prev.index.get(model.ids[i]);
        if (j === undefined) continue;
        seeds[i * 2] = from[j * 2];
        seeds[i * 2 + 1] = from[j * 2 + 1];
        if (this.flags[j] & FLAG_PINNED) {
          pins[i * 2] = seeds[i * 2];
          pins[i * 2 + 1] = seeds[i * 2 + 1];
        }
        known++;
      }
    }
    const version = ++this.version;
    this.pending = { model, groups, version };
    this.settled = false;
    this.settledAt = 0;
    let transitionMs = 0;
    if (opts.layout) {
      this.autoFit = false;
      const token = getComputedStyle(this.el).getPropertyValue('--duration').trim();
      const duration = (parseFloat(token) || 0) * (token.endsWith('ms') ? 1 : 1000);
      transitionMs = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : duration;
      this.animateTo(opts.layout.camera, transitionMs);
    } else if (!prev || known === 0) this.autoFit = true;
    void this.layoutReady.then(() => {
      if (this.disposed || this.pending?.version !== version) return;
      if (this.forces) this.layout?.send({ type: 'forces', params: this.forces });
      const transfer: Transferable[] = known ? [seeds.buffer, pins.buffer] : [];
      if (targets) transfer.push(targets.buffer);
      this.layout?.send(
        { type: 'graph', version, ids: model.ids, links: model.links, seeds: known ? seeds : undefined, pins: known ? pins : undefined, cacheKey: opts.cacheKey, restorePins: targets, transitionMs },
        transfer,
      );
    });
  }

  captureLayout(): GraphLayout {
    const camera = { ...(this.camAnim?.to ?? this.cam) };
    if (this.layoutTarget) return { camera, pins: this.layoutTarget.pins };
    if (this.capturedPins) return { camera, pins: this.capturedPins };
    const pins: GraphLayout['pins'] = [];
    if (this.model) for (let i = 0; i < this.model.ids.length; i++) {
      if (this.flags[i] & FLAG_PINNED) pins.push({ id: this.model.ids[i], x: this.positions[i * 2], y: this.positions[i * 2 + 1] });
    }
    this.capturedPins = pins.sort((a, b) => a.id.localeCompare(b.id));
    return { camera, pins: this.capturedPins };
  }

  /** Makes the pending model current once its first positions arrive. */
  private activate(p: { model: GraphModel; groups: GroupColoring | null }, positions: Float32Array): void {
    const model = p.model;
    const n = model.ids.length;
    const wasEmpty = !this.model || this.model.ids.length === 0;
    this.model = model;
    this.groups = p.groups;
    this.pending = null;
    if (this.mosaic) {
      this.mosaic = null;
      this.updateLayoutPause();
      this.hooks.onMosaicChange?.(false);
    }
    this.positions = positions;
    this.posStamp++;
    this.flags = new Uint8Array(n);
    for (let i = 0; i < n; i++) if (model.kinds[i] === NodeKind.Diagram) this.flags[i] = FLAG_DIAGRAM;
    this.order = Uint32Array.from({ length: n }, (_, i) => i).sort((a, b) => model.degree[b] - model.degree[a]);
    this.enterOrder = new Float32Array(n);
    for (let k = 0; k < n; k++) this.enterOrder[this.order[k]] = n > 1 ? k / (n - 1) : 0;
    this.adj = adjacency(n, model.links);
    this.depthOf = null;
    this.typedPairs = new Map();
    if (model.linkTypes) {
      for (let k = 0; k < model.linkCount; k++) {
        const t = model.linkTypes[k];
        if (!t) continue;
        const a = model.links[k * 2];
        const b = model.links[k * 2 + 1];
        this.typedPairs.set(a * 0x4000000 + b, t);
        if (!this.typedPairs.has(b * 0x4000000 + a)) this.typedPairs.set(b * 0x4000000 + a, t);
      }
    }
    this.hover = this.shown = -1;
    this.dim = 0;
    this.el.classList.remove('is-hovering-node');
    this.press = null;
    this.dragOverride = null;
    this.timelapse = null;
    this.selected = this.selectedId ? (model.index.get(this.selectedId) ?? -1) : -1;
    if (wasEmpty) this.enterStart = performance.now();
    this.renderer.setTopology(n, model.links, model.linkTypes ?? null);
    this.restyle();
    this.renderer.setFlags(this.flags);
    this.awaitingFirstFrame = true;
  }

  setGroups(groups: GroupColoring | null): void {
    if (this.pending) this.pending.groups = groups;
    this.groups = groups;
    this.recolor();
  }

  /** Hides the links of these types (lowercased names). Changes colors only, not the layout. */
  setHiddenLinkTypes(names: readonly string[]): void {
    this.hiddenTypes = new Set(names);
    this.updatePalette();
    this.request();
  }

  private updatePalette(): void {
    const names = this.model?.typeNames ?? [];
    const p = this.palette;
    p.fill(0);
    for (let i = 0; i < names.length && i + 1 < LINK_PALETTE_SLOTS; i++) {
      const c = this.theme.linkTypes[linkTypeSlot(names[i])];
      const o = (i + 1) * 4;
      p[o] = c[0];
      p[o + 1] = c[1];
      p[o + 2] = c[2];
      p[o + 3] = this.hiddenTypes.has(names[i]) ? 0 : 1;
    }
    this.renderer.setLinkPalette(p);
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
    this.depthOf = null;
    this.recolor();
  }

  /** Marks the active note with a ring and keeps its label visible. */
  setSelected(id: string | null): void {
    this.selectedId = id;
    this.selected = id && this.model ? (this.model.index.get(id) ?? -1) : -1;
    this.request();
  }

  /** The note to show as active when no tab shows one: the last active note, in the square and ring styles only. */
  setActive(id: string | null): void {
    this.activeId = id;
    this.request();
  }

  /** The active note, or in square and ring styles the local graph's center, which stands for it. */
  private activeIndex(): number {
    if (this.selected >= 0 || !(this.square || this.hollow) || !this.model) return this.selected;
    const id = this.focusId ?? this.activeId;
    return id ? (this.model.index.get(id) ?? -1) : -1;
  }

  isPinned(index: number): boolean {
    return !!(this.flags[index] & FLAG_PINNED);
  }

  get pinnedCount(): number {
    let c = 0;
    for (let i = 0; i < this.flags.length; i++) if (this.flags[i] & FLAG_PINNED) c++;
    return c;
  }

  /** Frees one pinned node, or every pinned node with -1. */
  unpin(index: number): void {
    this.layout?.send({ type: 'unpin', index });
  }

  private restyle(): void {
    const m = this.model;
    if (!m) return;
    const n = m.ids.length;
    if (this.radii.length !== n) this.radii = new Float32Array(n);
    const t = this.theme;
    const rank = t.nodeRank ? degreeRanks(m.degree) : null;
    for (let i = 0; i < n; i++) {
      const base = rank ? (t.nodeBase + t.nodeSpread * 3.2 * rank[i]) * this.display.nodeSize : nodeRadius(m.degree[i], this.display.nodeSize, t.nodeBase, t.nodeSpread);
      this.radii[i] = base * (m.kinds[i] === NodeKind.Tag ? 0.9 : 1);
    }
    this.grid = new SpatialGrid();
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
    let maxDeg = 1;
    for (let i = 0; i < n; i++) if (m.degree[i] > maxDeg) maxDeg = m.degree[i];
    const logMax = Math.log1p(maxDeg);
    const tint: Rgba = [0, 0, 0, 1];
    const mosaicRadii = this.mosaic?.dir === 1 ? this.mosaic.radii : null;
    const bigTile = ((MOSAIC_CELL * 1.5) / 2) * MOSAIC_FILL / SQUARE_HALF;
    // Single tiles recede less on a dark canvas, where the same alpha leaves them near invisible.
    const recede = (t.bg[0] * 0.3 + t.bg[1] * 0.59 + t.bg[2] * 0.11) < 0.5 ? 0.72 : 0.38;
    const glazeOn = layoutValue('folderColor') === 'on';
    const active = this.activeIndex();
    const colorsByFolder = glazeOn ? glazeAssignments() : {};
    for (let i = 0; i < n; i++) {
      const g = this.groups?.assign[i] ?? -1;
      // Folder glazes color notes the user's own groups leave uncolored.
      const glaze = glazeOn && g < 0 && m.kinds[i] === NodeKind.Note ? folderColorIndex(m.ids[i], colorsByFolder) : 0;
      let c = (g >= 0 && groupColors[g]) || (glaze && t.glazes[glaze - 1]) || kindColor[m.kinds[i]] || t.note;
      if (i === focus) c = t.accent;
      else if (!this.square && !this.hollow && g < 0 && !glaze && m.kinds[i] === NodeKind.Note && maxDeg > 2) {
        // Hubs lean toward the accent color, so the structure reads at a glance.
        const k = 0.45 * Math.pow(Math.log1p(m.degree[i]) / logMax, 2);
        for (let j = 0; j < 3; j++) tint[j] = c[j] + (t.accent[j] - c[j]) * k;
        tint[3] = c[3];
        c = tint;
      }
      colors[i * 4] = Math.round(c[0] * 255);
      colors[i * 4 + 1] = Math.round(c[1] * 255);
      colors[i * 4 + 2] = Math.round(c[2] * 255);
      // Linked hubs carry the mosaic's color; single tiles recede so the big ones read first.
      const faded = mosaicRadii && mosaicRadii[i] < bigTile && i !== focus && i !== active ? recede : 1;
      colors[i * 4 + 3] = Math.round(c[3] * faded * 255);
    }
    this.renderer.setNodeStyle(this.radii, colors, this.enterOrder);
    this.updatePalette();
    this.el.style.setProperty('--gr-resolved-bg', `rgba(${t.bg.map((v, k) => (k < 3 ? Math.round(v * 255) : v)).join(',')})`);
    this.request();
  }

  /** Recomputes every flag: timelapse visibility, pins and the hovered neighborhood. */
  private rebuildFlags(pinned?: Uint8Array): void {
    const n = this.flags.length;
    const f = this.flags;
    const tl = this.timelapse;
    let visible = n;
    if (tl) {
      const p = Math.min(1, (performance.now() - tl.start) / tl.ms);
      visible = Math.floor(p * p * n + (p >= 1 ? n : 0));
    }
    for (let i = 0; i < n; i++) {
      let v = pinned ? (pinned[i] ? FLAG_PINNED : 0) : f[i] & FLAG_PINNED;
      v |= f[i] & FLAG_DIAGRAM;
      if (tl && tl.rank[i] >= visible) v |= FLAG_HIDDEN;
      f[i] = v;
    }
    this.markNeighbors(this.shown, true);
    this.renderer.setFlags(f);
    this.posStamp++;
  }

  private markNeighbors(i: number, on: boolean): void {
    if (i < 0 || i >= this.flags.length) return;
    const { start, list } = this.adj;
    const f = this.flags;
    for (let k = start[i]; k < start[i + 1]; k++) {
      const j = list[k];
      f[j] = on ? f[j] | FLAG_HIGHLIGHT : f[j] & ~FLAG_HIGHLIGHT;
    }
  }

  private recycle(buf: Float32Array<ArrayBufferLike>): void {
    if (this.layout?.inWorker && buf.buffer instanceof ArrayBuffer && buf.buffer.byteLength) this.layout.send({ type: 'recycle', buffer: buf.buffer }, [buf.buffer]);
    else if (this.layout && !this.layout.inWorker && buf.buffer instanceof ArrayBuffer) this.layout.send({ type: 'recycle', buffer: buf.buffer });
  }

  private onTick(t: LayoutTick | LayoutMosaic): void {
    if (t.type === 'mosaic') return this.onMosaic(t);
    if (this.mosaic && !(this.pending && t.version === this.pending.version)) {
      // The layout is paused under the mosaic; a tick already in flight only updates the kept positions.
      if (t.version === this.version && t.positions.length === this.mosaic.force.length) this.mosaic.force.set(t.positions);
      this.recycle(t.positions);
      return;
    }
    if (this.pending && t.version === this.pending.version && t.positions.length === this.pending.model.ids.length * 2) {
      const old = this.positions;
      this.activate(this.pending, t.positions);
      this.origin = t.origin ?? '';
      if (old.length) this.recycle(old);
    } else if (t.version !== this.version || this.pending || t.positions.length !== this.positions.length) {
      this.recycle(t.positions);
      return;
    } else {
      const old = this.positions;
      this.positions = t.positions;
      this.posStamp++;
      this.recycle(old);
    }
    this.alpha = t.alpha;
    if (t.pinned) {
      const target = this.layoutTarget;
      this.capturedPins = null;
      this.rebuildFlags(t.pinned);
      if (target) {
        const pins = target.pins.filter((p) => {
          const i = this.model!.index.get(p.id);
          return i !== undefined && t.pinned![i] && (t.restoring ||
            (this.positions[i * 2] === Math.fround(p.x) && this.positions[i * 2 + 1] === Math.fround(p.y)));
        });
        // Keep exact saved coordinates only while the worker still agrees with those pins.
        if (pins.length === this.pinnedCount) this.capturedPins = pins.length === target.pins.length ? target.pins : pins;
      }
      if (!t.restoring) this.layoutTarget = undefined;
      this.hooks.onLayoutChange?.();
    }
    if (!t.restoring) this.layoutTarget = undefined;
    if (t.origin) this.origin = t.origin;
    if (t.settled !== this.settled) {
      this.settled = t.settled;
      this.settledAt = t.settled ? performance.now() : 0;
      this.hooks.onSettledChange?.(t.settled);
    }
    const d = this.dragOverride;
    if (d) {
      this.positions[d.index * 2] = d.x;
      this.positions[d.index * 2 + 1] = d.y;
    }
    this.renderer.setPositions(this.positions);
    this.layoutArea = this.measureArea();
    this.meanLinkLength = this.sampleLinkLength();
    if (this.autoFit && !this.camAnim) this.fit(false);
    this.request();
  }

  private sampleLinkLength(): number {
    const m = this.model;
    const p = this.positions;
    if (!m || !m.linkCount) return 0;
    const L = m.links;
    const step = Math.max(1, Math.floor(m.linkCount / 1000));
    let sum = 0;
    let count = 0;
    for (let k = 0; k < m.linkCount; k += step) {
      const a = L[k * 2];
      const b = L[k * 2 + 1];
      sum += Math.hypot(p[a * 2] - p[b * 2], p[a * 2 + 1] - p[b * 2 + 1]);
      count++;
    }
    return sum / count;
  }

  /** Area of the layout's bounding box, from a sample of nodes. */
  private measureArea(): number {
    const p = this.positions;
    const n = p.length / 2;
    const step = Math.max(1, Math.floor(n / 400));
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (let i = 0; i < n; i += step) {
      const x = p[i * 2];
      const y = p[i * 2 + 1];
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
    return n ? Math.max(1, (x1 - x0) * (y1 - y0)) : 1;
  }

  // ---- camera ----

  private bounds(): { x0: number; y0: number; x1: number; y1: number } | null {
    const n = this.flags.length;
    if (!n || this.positions.length < n * 2) return null;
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
    // The last row of captions hangs below the lowest tile.
    if (this.mosaic) y1 += MOSAIC_CELL * 2;
    return x0 === Infinity ? null : { x0, y0, x1, y1 };
  }

  /** Zooms so every node is visible. */
  fit(animate = true): void {
    const b = this.bounds();
    if (!b) return;
    const pad = Math.min(80, Math.max(24, Math.min(this.width, this.height) * 0.1));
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
    this.animateTo({ x: this.positions[i * 2], y: this.positions[i * 2 + 1], zoom: Math.max(this.cam.zoom, 1.2) }, 520);
  }

  zoomBy(factor: number): void {
    this.autoFit = false;
    this.zoomAt(this.width / 2, this.height / 2, factor, true);
  }

  private animateTo(to: Camera, ms = 420): void {
    this.zoomAnim = null;
    if (ms <= 0 || (this.cam.x === to.x && this.cam.y === to.y && this.cam.zoom === to.zoom)) {
      this.cam = { ...to };
      this.camAnim = null;
      this.hooks.onLayoutChange?.();
      this.request();
      return;
    }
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
      this.hooks.onLayoutChange?.();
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
    if (!n || this.positions.length < n * 2) return -1;
    const [wx, wy] = this.screenToWorld(sx, sy);
    const z = this.cam.zoom;
    const slop = touch ? 10 : 4;
    const pos = this.positions;
    const flags = this.flags;
    this.grid.build(pos, this.radii, n, (i) => !!(flags[i] & FLAG_HIDDEN), this.posStamp);
    // A square's corners reach past its circle; this radius splits the difference between its sides and corners.
    const k = this.square || this.mosaic ? 1.13 : 1;
    const lin = !!this.mosaic;
    const reach = (screenRadius(this.grid.largestRadius, z, lin) * DIAMOND_HALF + slop) / z;
    return this.grid.pick(pos, wx, wy, reach, (i) => (screenRadius(this.radii[i], z, lin) * (flags[i] & FLAG_DIAGRAM ? DIAMOND_HALF : k) + slop) / z);
  }

  private setHover(i: number): void {
    if (i === this.hover) return;
    this.hover = i;
    if (i >= 0 && i !== this.shown) {
      this.markNeighbors(this.shown, false);
      this.shown = i;
      this.markNeighbors(i, true);
      this.renderer.setFlags(this.flags);
      this.uploadHoverLinks(i);
    }
    this.el.classList.toggle('is-hovering-node', i >= 0);
    this.request();
  }

  private uploadHoverLinks(i: number): void {
    const { start, list } = this.adj;
    const count = start[i + 1] - start[i];
    if (this.hoverPairs.length < count * 2) this.hoverPairs = new Uint32Array(count * 4);
    if (this.hoverTypes.length < count) this.hoverTypes = new Uint8Array(count * 2);
    const typed = this.typedPairs.size > 0;
    for (let k = 0; k < count; k++) {
      const j = list[start[i] + k];
      this.hoverPairs[k * 2] = i;
      this.hoverPairs[k * 2 + 1] = j;
      this.hoverTypes[k] = typed ? (this.typedPairs.get(i * 0x4000000 + j) ?? 0) : 0;
    }
    this.renderer.setHighlightLinks(this.hoverPairs, count, this.hoverTypes);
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
        // Tiles on the mosaic stay in their cells.
        if (p.index >= 0 && p.button === 0 && !this.pan && !this.mosaic) {
          const [wx, wy] = this.screenToWorld(x, y);
          this.dragOverride = { index: p.index, x: wx, y: wy };
          this.positions[p.index * 2] = wx;
          this.positions[p.index * 2 + 1] = wy;
          this.posStamp++;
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
      this.hooks.onLayoutChange?.();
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
        this.layout?.send({ type: 'release', index: this.dragOverride.index, pin: this.pinOnDrag && !cancelled });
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
    const dt = Math.min(64, this.lastFrame ? t0 - this.lastFrame : 16);
    this.lastFrame = t0;
    let again = false;
    if (this.camAnim) {
      const a = this.camAnim;
      const p = Math.min(1, (t0 - a.start) / a.ms);
      // Ease in-out cubic, with zoom interpolated in log space so it feels uniform.
      const e = p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
      const lz = Math.log(a.from.zoom) + (Math.log(a.to.zoom) - Math.log(a.from.zoom)) * e;
      this.cam = { x: a.from.x + (a.to.x - a.from.x) * e, y: a.from.y + (a.to.y - a.from.y) * e, zoom: Math.exp(lz) };
      if (p >= 1) { this.cam = { ...a.to }; this.camAnim = null; this.hooks.onLayoutChange?.(); }
      else again = true;
    }
    if (this.zoomAnim) {
      const z = this.zoomAnim;
      const cur = Math.log(this.cam.zoom);
      const tgt = Math.log(z.target);
      const next = Math.abs(tgt - cur) < 0.002 ? tgt : cur + (tgt - cur) * 0.32;
      this.applyZoom(z.sx, z.sy, Math.exp(next));
      if (next === tgt) { this.zoomAnim = null; this.hooks.onLayoutChange?.(); }
      else again = true;
    }
    if (this.timelapse) {
      this.rebuildFlags();
      if (performance.now() - this.timelapse.start >= this.timelapse.ms) {
        this.timelapse = null;
        this.rebuildFlags();
      } else again = true;
    }
    // Hover highlight eases in and out.
    const target = this.hover >= 0 ? 1 : 0;
    if (this.dim !== target) {
      const step = dt / DIM_MS;
      this.dim = target ? Math.min(1, this.dim + step) : Math.max(0, this.dim - step);
      if (this.dim === 0 && this.hover < 0 && this.shown >= 0) {
        this.markNeighbors(this.shown, false);
        this.shown = -1;
        this.renderer.setFlags(this.flags);
      }
      again = true;
    }
    if (this.mosaic?.target && this.stepMosaic(t0)) again = true;
    const enter = this.enterStart ? Math.min(1, (t0 - this.enterStart) / ENTER_MS) : 1;
    if (enter < 1) again = true;
    const m = this.model;
    const z = this.cam.zoom;
    const lineWidthPx = this.display.linkThickness * Math.min(1.6, Math.max(0.45, Math.sqrt(z)));
    // Fewer links on screen draw stronger; a dense hairball fades so structure shows through.
    const viewArea = (this.width * this.height) / (z * z);
    const visibleLinks = (m?.linkCount ?? 0) * Math.min(1, viewArea / this.layoutArea);
    const linkAlpha = Math.min(1, Math.max(0.22, Math.sqrt(2500 / Math.max(1, visibleLinks))));
    // Level of detail: estimated link coverage in CSS px against a budget of a few view areas.
    const diag = Math.hypot(this.width, this.height);
    const coverage = visibleLinks * Math.min(this.meanLinkLength * z, diag) * (lineWidthPx + 1.5);
    const linkFraction = coverage > 0 ? Math.min(1, (LINK_COVERAGE_BUDGET * this.width * this.height) / coverage) : 1;
    const hover = this.shown;
    // Tiles carry the mosaic; only the hovered tile's links draw over them.
    const tiles = this.mosaic?.dir === 1;
    const active = this.activeIndex();
    this.renderer.render(this.cam, { arrows: this.display.arrows, lineWidthPx, hover, selected: active, dim: easeInOut(this.dim), linkAlpha, linkFraction, enter, theme: this.theme, square: this.square || !!this.mosaic, ring: this.hollow && !this.mosaic, accentSelected: (this.square || this.hollow) && layoutValue('folderColor') !== 'on', linear: !!this.mosaic, hideLinks: tiles });
    const rings = this.rings && m ? this.ringGeometry() : null;
    this.lastLinkFraction = linkFraction;
    const t1 = performance.now();
    this.stats.maxRender = Math.max(this.stats.maxRender, t1 - t0);
    // Captions are placed first so node labels give way to them.
    const captions = (this.theme.captions || !!this.mosaic) && !this.focusId && m ? this.placeFolderCaptions(m) : [];
    const reserved = [...(rings?.labels ?? []), ...captions.map((c) => ({ x0: c.box.x0 - 3, y0: c.box.y0 - 2, x1: c.box.x1 + 3, y1: c.box.y1 + 2 }))];
    const overlay = this.square || this.hollow || !!this.mosaic;
    this.stats.labels = m
      ? this.labelLayer.render(
          this.cam,
          { labels: m.labels, order: this.order, positions: this.positions, radii: this.radii, flags: this.flags, hover, dim: easeInOut(this.dim), neighbors: this.shown >= 0 ? this.adj.start[this.shown + 1] - this.adj.start[this.shown] : 0, selected: active, textFade: this.display.textFade, enter, linear: !!this.mosaic, namedOnly: tiles, selectedAt: tiles ? this.selectedLabelAnchor(m, active) : undefined, reserved: reserved.length ? reserved : undefined, underlay: (ctx) => {
            if (rings) this.drawRings(ctx, rings);
            if (m && active >= 0 && overlay) this.drawActiveLinks(ctx, m, active);
          } },
          this.theme,
        )
      : 0;
    if (captions.length) this.drawCaptions(captions);
    if (this.awaitingFirstFrame) {
      this.awaitingFirstFrame = false;
      this.firstLayoutFrameAt = performance.now();
    }
    const cost = performance.now() - t0;
    this.stats.maxLabels = Math.max(this.stats.maxLabels, performance.now() - t1);
    this.stats.frames++;
    this.stats.total += cost;
    this.stats.max = Math.max(this.stats.max, cost);
    if (again) this.request();
    else this.lastFrame = 0;
  }

  // ---- mosaic ----

  get isMosaic(): boolean {
    return !!this.mosaic && this.mosaic.dir === 1;
  }

  /**
   * Moves the nodes onto the mosaic lattice, in patches per top-level folder near each folder's
   * cluster, or back to their force positions. The layout pauses while the mosaic shows.
   */
  setMosaic(on: boolean): void {
    const m = this.model;
    if (!m || !this.layout) return;
    if (on) {
      if (this.mosaic?.dir === 1) return;
      const force = this.mosaic?.force ?? Float32Array.from(this.positions);
      this.mosaic = { force, target: null, radii: null, from: force, start: 0, dir: 1, ms: settleMs(this.el) };
      this.updateLayoutPause();
      const patch = new Map<string, number>();
      const groups = new Int32Array(m.ids.length);
      for (let i = 0; i < m.ids.length; i++) {
        // Root notes, tags and unresolved links share one patch of their own.
        const top = m.kinds[i] === NodeKind.Tag || m.kinds[i] === NodeKind.Unresolved ? '' : topFolder(m.ids[i]);
        let g = patch.get(top);
        if (g === undefined) patch.set(top, (g = patch.size));
        groups[i] = g;
      }
      this.mosaicGroups = groups;
      this.layout.send({ type: 'mosaic', version: this.version, groups, degree: m.degree, cell: MOSAIC_CELL });
      return;
    }
    const mo = this.mosaic;
    if (!mo || mo.dir === -1) return;
    if (!mo.target) {
      this.mosaic = null;
      this.updateLayoutPause();
      return;
    }
    mo.from = Float32Array.from(this.positions);
    mo.dir = -1;
    mo.start = performance.now();
    this.request();
  }

  private onMosaic(t: LayoutMosaic): void {
    const mo = this.mosaic;
    const n = this.flags.length;
    if (!mo || mo.dir !== 1 || t.version !== this.version || t.x.length !== n) return;
    const target = new Float32Array(n * 2);
    const radii = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      target[i * 2] = t.x[i];
      target[i * 2 + 1] = t.y[i];
      radii[i] = ((MOSAIC_CELL * t.size[i]) / 2) * MOSAIC_FILL / SQUARE_HALF;
    }
    mo.target = target;
    mo.radii = radii;
    mo.from = Float32Array.from(this.positions);
    mo.start = performance.now();
    // The view owns this buffer while the mosaic shows, so it is never recycled to the worker.
    this.positions = Float32Array.from(this.positions);
    this.radii = radii;
    this.grid = new SpatialGrid();
    this.recolor();
    if (this.autoFit) this.fit(true);
    this.request();
  }

  /** Advances the mosaic animation; true while it still runs. */
  private stepMosaic(now: number): boolean {
    const mo = this.mosaic!;
    const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    const p = reduce || mo.ms <= 0 ? 1 : Math.min(1, (now - mo.start) / mo.ms);
    if (mo.start < 0) return false;
    const e = easeInOut(p);
    const to = mo.dir === 1 ? mo.target! : mo.force;
    const from = mo.from;
    const pos = this.positions;
    for (let k = 0; k < pos.length; k++) pos[k] = from[k] + (to[k] - from[k]) * e;
    this.posStamp++;
    this.renderer.setPositions(pos);
    if (p < 1) return true;
    if (mo.dir === -1) {
      this.mosaic = null;
      this.positions = mo.force;
      this.renderer.setPositions(this.positions);
      this.restyle();
      this.updateLayoutPause();
    } else mo.start = -1;
    return false;
  }

  /** Link depths 1 to 3 from the focus node, by breadth-first search over the adjacency list. */
  private ringDepths(focus: number): Uint8Array {
    const n = this.flags.length;
    const depth = new Uint8Array(n).fill(255);
    const { start, list } = this.adj;
    depth[focus] = 0;
    let frontier = [focus];
    for (let d = 1; d <= 3 && frontier.length; d++) {
      const next: number[] = [];
      for (const i of frontier) {
        for (let k = start[i]; k < start[i + 1]; k++) {
          const j = list[k];
          if (depth[j] === 255) {
            depth[j] = d;
            next.push(j);
          }
        }
      }
      frontier = next;
    }
    return depth;
  }

  /**
   * Range rings at the mean distance of each link depth from the local graph's center, with small
   * depth labels. The force layout does not pull nodes onto the rings; the rings follow the nodes.
   * The label boxes go to the label layer first, so node labels keep clear of them.
   */
  private ringGeometry(): RingGeometry | null {
    const m = this.model;
    const focus = this.focusId && m ? m.index.get(this.focusId) : undefined;
    if (focus === undefined || this.positions.length < this.flags.length * 2) return null;
    if (!this.depthOf || this.depthOf.length !== this.flags.length) this.depthOf = this.ringDepths(focus);
    const depth = this.depthOf;
    const p = this.positions;
    const fx = p[focus * 2];
    const fy = p[focus * 2 + 1];
    const sum = [0, 0, 0, 0];
    const count = [0, 0, 0, 0];
    for (let i = 0; i < depth.length; i++) {
      const d = depth[i];
      if (d < 1 || d > 3 || this.flags[i] & FLAG_HIDDEN) continue;
      sum[d] += Math.hypot(p[i * 2] - fx, p[i * 2 + 1] - fy);
      count[d]++;
    }
    const ctx = this.labelCanvas.getContext('2d');
    if (!ctx) return null;
    const z = this.cam.zoom;
    const cx = (fx - this.cam.x) * z + this.width / 2;
    const cy = (fy - this.cam.y) * z + this.height / 2;
    const near = new NodeScreenGrid();
    const mosaicMode = !!this.mosaic;
    for (let i = 0; i < this.flags.length; i++) {
      if (this.flags[i] & FLAG_HIDDEN) continue;
      near.add((p[i * 2] - this.cam.x) * z + this.width / 2, (p[i * 2 + 1] - this.cam.y) * z + this.height / 2, screenRadius(this.radii[i], z, mosaicMode) + 2);
    }
    ctx.save();
    ctx.font = `500 11px ${this.theme.font}`;
    const centerLabel = Math.min(48, m!.labels[focus].length) * 6.5;
    const rings: RingGeometry['rings'] = [];
    const labels: RingGeometry['labels'] = [];
    let last = 0;
    for (let d = 1; d <= 3; d++) {
      if (!count[d]) continue;
      // Rings keep their order even when a deeper layer sits closer on average.
      const r = Math.max(sum[d] / count[d], last * 1.15) * z;
      last = r / z;
      const text = d === 1 ? '1 hop' : `${d} hops`;
      const w = ctx.measureText(text).width;
      // Put the label where the ring is on screen and no node is: the first free spot of a few angles.
      let at = { x: cx + r + 4, y: cy - 3 };
      let best = Infinity;
      for (const angle of [0, -Math.PI / 4, Math.PI / 4, -Math.PI / 2, Math.PI / 2, Math.PI, -Math.PI * 0.75, Math.PI * 0.75]) {
        const x = cx + Math.cos(angle) * r + (Math.cos(angle) < -0.3 ? -4 - w : 4);
        const y = cy + Math.sin(angle) * r - 3;
        if (!(x > 6 && x + w < this.width - 6 && y > 16 && y < this.height - 6)) continue;
        let cost = near.count(x, y - 11, x + w, y + 3);
        // The center's own label sits right under it.
        if (x + w > cx - centerLabel / 2 && x < cx + centerLabel / 2 && y + 3 > cy && y - 11 < cy + 26) cost += 5;
        if (cost < best) {
          best = cost;
          at = { x, y };
          if (!cost) break;
        }
      }
      rings.push({ r, text, x: at.x, y: at.y });
      labels.push({ x0: at.x - 2, y0: at.y - 12, x1: at.x + w + 2, y1: at.y + 3 });
    }
    ctx.restore();
    return { cx, cy, rings, labels };
  }

  private drawRings(ctx: CanvasRenderingContext2D, g: RingGeometry): void {
    const t = this.theme.text;
    const ink = (alpha: number) => `rgba(${Math.round(t[0] * 255)},${Math.round(t[1] * 255)},${Math.round(t[2] * 255)},${alpha})`;
    ctx.save();
    // Crosshair through the center, like a range finder's axes.
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 4]);
    ctx.strokeStyle = ink(0.35);
    ctx.beginPath();
    ctx.moveTo(g.cx, 0);
    ctx.lineTo(g.cx, this.height);
    ctx.moveTo(0, g.cy);
    ctx.lineTo(this.width, g.cy);
    ctx.stroke();
    ctx.font = `500 11px ${this.theme.font}`;
    ctx.textBaseline = 'bottom';
    g.rings.forEach((ring, k) => {
      ctx.lineWidth = 1.4;
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = ink(0.7 - k * 0.1);
      ctx.beginPath();
      ctx.arc(g.cx, g.cy, ring.r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.lineWidth = 3;
      ctx.strokeStyle = `rgba(${Math.round(this.theme.bg[0] * 255)},${Math.round(this.theme.bg[1] * 255)},${Math.round(this.theme.bg[2] * 255)},0.85)`;
      ctx.strokeText(ring.text, ring.x, ring.y);
      ctx.fillStyle = ink(0.85);
      ctx.fillText(ring.text, ring.x, ring.y);
    });
    ctx.restore();
  }

  /** The active note's links with their type slots, cached until the model or the note changes. */
  private activeLinks(m: GraphModel, active: number): { far: Uint32Array; slots: Uint8Array } {
    const c = this.activeLinkCache;
    if (c && c.model === m && c.active === active) return c;
    const far: number[] = [];
    const slots: number[] = [];
    for (let k = 0; k < m.linkCount; k++) {
      const a = m.links[k * 2];
      const b = m.links[k * 2 + 1];
      const j = a === active ? b : b === active ? a : -1;
      if (j < 0 || j === active) continue;
      far.push(j);
      slots.push(m.linkTypes?.[k] ?? 0);
    }
    const out = { model: m, active, far: Uint32Array.from(far), slots: Uint8Array.from(slots) };
    this.activeLinkCache = out;
    return out;
  }

  /** True when the link type of `slot` is hidden in the palette, as both renderers test it. */
  private slotHidden(slot: number): boolean {
    return slot > 0 && slot < LINK_PALETTE_SLOTS && this.palette[slot * 4 + 3] === 0;
  }

  /**
   * Links of the active note in the accent color, stopping at the edge of each node. In the mosaic
   * one light line per linked patch runs to the patch's center, and tiles are cut out of the strokes
   * so the lines pass beneath them.
   */
  private drawActiveLinks(ctx: CanvasRenderingContext2D, m: GraphModel, active: number): void {
    const n = this.flags.length;
    if (active >= n || this.positions.length < n * 2 || this.flags[active] & FLAG_HIDDEN) return;
    const { far, slots } = this.activeLinks(m, active);
    const z = this.cam.zoom;
    const lin = !!this.mosaic;
    const p = this.positions;
    const px = (i: number) => (p[i * 2] - this.cam.x) * z + this.width / 2;
    const py = (i: number) => (p[i * 2 + 1] - this.cam.y) * z + this.height / 2;
    const a = this.theme.accent;
    const x0 = px(active);
    const y0 = py(active);
    ctx.save();
    ctx.lineCap = 'round';
    if (lin) {
      const groups = this.mosaicGroups;
      if (this.mosaic?.dir !== 1 || !groups) {
        ctx.restore();
        return;
      }
      const patch = new Map<number, { x: number; y: number; k: number }>();
      for (let k = 0; k < far.length; k++) {
        const j = far[k];
        if (this.flags[j] & FLAG_HIDDEN || this.slotHidden(slots[k]) || groups[j] === groups[active]) continue;
        const g = patch.get(groups[j]) ?? { x: 0, y: 0, k: 0 };
        g.x += px(j);
        g.y += py(j);
        g.k++;
        patch.set(groups[j], g);
      }
      for (const g of patch.values()) {
        ctx.strokeStyle = css([a[0], a[1], a[2], a[3] * 0.32]);
        ctx.lineWidth = Math.min(3, 1 + Math.log2(g.k) * 0.5);
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(g.x / g.k, g.y / g.k);
        ctx.stroke();
      }
      ctx.globalCompositeOperation = 'destination-out';
      ctx.fillStyle = '#000';
      for (let i = 0; i < n; i++) {
        if (this.flags[i] & FLAG_HIDDEN) continue;
        const h = screenRadius(this.radii[i], z, true) * SQUARE_HALF + 0.5;
        const x = px(i);
        const y = py(i);
        if (x + h < 0 || x - h > this.width || y + h < 0 || y - h > this.height) continue;
        ctx.fillRect(x - h, y - h, h * 2, h * 2);
      }
      ctx.restore();
      return;
    }
    const degree = far.length;
    ctx.strokeStyle = css([a[0], a[1], a[2], a[3] * Math.max(0.4, Math.min(1, Math.sqrt(14 / Math.max(1, degree))))]);
    ctx.lineWidth = Math.max(1.2, this.display.linkThickness * 1.5);
    const r0 = screenRadius(this.radii[active], z, lin) * SQUARE_HALF;
    ctx.beginPath();
    for (let k = 0; k < far.length; k++) {
      const j = far[k];
      if (this.flags[j] & FLAG_HIDDEN || this.slotHidden(slots[k])) continue;
      const x1 = px(j);
      const y1 = py(j);
      const len = Math.hypot(x1 - x0, y1 - y0);
      const r1 = screenRadius(this.radii[j], z, lin) * SQUARE_HALF;
      if (len <= r0 + r1 + 2) continue;
      const ux = (x1 - x0) / len;
      const uy = (y1 - y0) / len;
      ctx.moveTo(x0 + ux * r0, y0 + uy * r0);
      ctx.lineTo(x1 - ux * r1, y1 - uy * r1);
    }
    ctx.stroke();
    ctx.restore();
  }

  /** Builds the cluster anchors of the folder captions in world units; cached per layout step. */
  private captionItems(m: GraphModel, mosaic: boolean): CaptionItem[] {
    const n = this.flags.length;
    if (this.captionCache && this.captionCache.stamp === this.posStamp && this.captionCache.mosaic === mosaic) return this.captionCache.items;
    const acc = new Map<string, { sx: number; sy: number; x0: number; x1: number; y0: number; y1: number; k: number; nodes: number[] }>();
    for (let i = 0; i < n; i++) {
      if (m.kinds[i] !== NodeKind.Note || this.flags[i] & FLAG_HIDDEN) continue;
      const top = topFolder(m.ids[i]);
      if (!top) continue;
      const x = this.positions[i * 2];
      const y = this.positions[i * 2 + 1];
      // A tile's drawn half side; a tile fills its radius's square, so this is its true edge.
      const h = mosaic ? this.radii[i] * SQUARE_HALF : 0;
      const a = acc.get(top) ?? { sx: 0, sy: 0, x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity, k: 0, nodes: [] };
      a.sx += x;
      a.sy += y;
      a.x0 = Math.min(a.x0, x - h);
      a.x1 = Math.max(a.x1, x + h);
      a.y0 = Math.min(a.y0, y - h);
      a.y1 = Math.max(a.y1, y + h);
      a.k++;
      a.nodes.push(i);
      acc.set(top, a);
    }
    let gx = 0;
    let gy = 0;
    let total = 0;
    for (const a of acc.values()) {
      gx += a.sx;
      gy += a.sy;
      total += a.k;
    }
    gx /= total || 1;
    gy /= total || 1;
    const items: CaptionItem[] = [];
    if (acc.size >= 2) {
      let spare = 0;
      for (const [text, a] of acc) {
        if (mosaic) {
          // Directly under the patch, which the lattice keeps clear for it.
          items.push({ text, x: (a.x0 + a.x1) / 2, y: a.y1 + MOSAIC_CELL * 0.25, dx: 0, dy: 0, top: a.y0, count: a.k });
          continue;
        }
        // On the ray from the graph's center through the cluster's center, at the edge of most of its nodes.
        let ux = a.sx / a.k - gx;
        let uy = a.sy / a.k - gy;
        let len = Math.hypot(ux, uy);
        if (len < 1e-3) {
          const angle = (spare++ * 2.399963) % (Math.PI * 2);
          ux = Math.cos(angle);
          uy = Math.sin(angle);
          len = 1;
        }
        ux /= len;
        uy /= len;
        const reaches = a.nodes.map((i) => (this.positions[i * 2] - gx) * ux + (this.positions[i * 2 + 1] - gy) * uy + this.radii[i]).sort((p, q) => p - q);
        const reach = reaches[Math.min(reaches.length - 1, Math.floor(reaches.length * 0.85))];
        items.push({ text, x: gx + ux * reach, y: gy + uy * reach, dx: ux, dy: uy, top: 0, count: a.k });
      }
      items.sort((p, q) => q.count - p.count);
    }
    this.captionCache = { stamp: this.posStamp, mosaic, items };
    return items;
  }

  /**
   * Folder captions (token `--gr-captions`) at the edge of each cluster's nodes, or under its tile
   * patch in the mosaic, kept inside the canvas and clear of each other.
   */
  private placeFolderCaptions(m: GraphModel): PlacedCaption[] {
    if (this.positions.length < this.flags.length * 2) return [];
    const mosaic = this.isMosaic || (!!this.mosaic && this.mosaic.dir === -1);
    const items = this.captionItems(m, mosaic);
    if (!items.length) return [];
    const ctx = this.labelCanvas.getContext('2d');
    if (!ctx) return [];
    const th = this.theme;
    const style = `${th.captionFont}|${th.captionSpacing}`;
    if (style !== this.captionStyle) {
      this.captionStyle = style;
      this.captionWidths.clear();
    }
    ctx.save();
    ctx.font = th.captionFont;
    (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = `${th.captionSpacing}px`;
    const z = this.cam.zoom;
    const h = Math.ceil(parseFloat(th.captionFont.match(/(\d+(?:\.\d+)?)px/)?.[1] ?? '12') * 1.25);
    const anchors: CaptionAnchor[] = [];
    for (const c of items) {
      let w = this.captionWidths.get(c.text);
      if (w === undefined) {
        w = ctx.measureText(c.text).width;
        this.captionWidths.set(c.text, w);
      }
      anchors.push({ text: c.text, x: (c.x - this.cam.x) * z + this.width / 2, y: (c.y - this.cam.y) * z + this.height / 2, dx: c.dx, dy: c.dy, w, h, below: mosaic });
    }
    ctx.restore();
    return placeCaptions(anchors, this.width, this.height);
  }

  private drawCaptions(placed: PlacedCaption[]): void {
    const ctx = this.labelCanvas.getContext('2d');
    if (!ctx) return;
    const th = this.theme;
    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.font = th.captionFont;
    (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = `${th.captionSpacing}px`;
    ctx.textBaseline = this.isMosaic || (!!this.mosaic && this.mosaic.dir === -1) ? 'top' : 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 5;
    ctx.strokeStyle = `rgba(${th.bg.slice(0, 3).map((c) => Math.round(c * 255)).join(',')},0.92)`;
    ctx.fillStyle = css(th.captionColor);
    for (const c of placed) {
      ctx.textAlign = c.align;
      ctx.strokeText(c.text, c.x, c.y);
      ctx.fillText(c.text, c.x, c.y);
    }
    ctx.restore();
  }

  /** Where the active tile's label goes when its tile cannot hold it: centered above its patch, clear of tiles. */
  private selectedLabelAnchor(m: GraphModel, active: number): { x: number; y: number } | undefined {
    if (active < 0 || !this.captionCache || !this.captionCache.mosaic) return undefined;
    const item = this.captionCache.items.find((c) => c.text === topFolder(m.ids[active]));
    if (!item) return undefined;
    const z = this.cam.zoom;
    return { x: (item.x - this.cam.x) * z + this.width / 2, y: (item.top - this.cam.y) * z + this.height / 2 - 24 };
  }

  /** Number of link depths that have a ring, for tests; 0 while rings are off. */
  get ringCount(): number {
    return this.rings && this.depthOf ? new Set([...this.depthOf].filter((d) => d >= 1 && d <= 3)).size : 0;
  }

  getStats(reset = false): FrameStats {
    const s = this.stats;
    const out: FrameStats = {
      renderer: this.renderer.kind,
      gpu: this.renderer instanceof WebGLRenderer ? this.renderer.gpu : '',
      layoutInWorker: this.layout?.inWorker ?? false,
      frames: s.frames,
      meanFrameMs: s.frames ? s.total / s.frames : 0,
      maxFrameMs: s.max,
      labels: s.labels,
      alpha: this.alpha,
      settled: this.settled,
      zoom: this.cam.zoom,
      firstLayoutFrameAt: this.firstLayoutFrameAt,
      settledAt: this.settledAt,
      layoutOrigin: this.origin,
      linkFraction: this.lastLinkFraction,
      maxRenderMs: s.maxRender,
      maxLabelsMs: s.maxLabels,
    };
    if (reset) this.stats = { frames: 0, total: 0, max: 0, labels: s.labels, maxRender: 0, maxLabels: 0 };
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
    this.model = this.pending = null;
    this.positions = new Float32Array(0);
    this.grid = new SpatialGrid();
  }
}

function easeInOut(t: number): number {
  return t * t * (3 - 2 * t);
}
