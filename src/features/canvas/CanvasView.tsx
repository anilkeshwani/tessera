import { createMemo, createSignal, For, onCleanup, onMount, Show, type JSX } from 'solid-js';
import type { App } from '@/core/app';
import type { VaultEntry } from '@/core/vault';
import type { Leaf, MenuItem } from '@/ui/api';
import { Icon } from '@/ui/Icon';
import type { CanvasContext } from './context';
import { CanvasController, defaultSize, GRID, mediaKind } from './controller';
import { createEdgeGeometry, EdgeLabel, EdgeView } from './EdgeView';
import {
  anchor, bounds, edgeGeometry, hitTest, marqueeSelect, nearestSide, rectFromPoints, sideFacing, snapRect, snapValue,
  type Guide, type Point, type Rect,
} from './geometry';
import { colorCss, newId, PRESET_COLORS, safeHttpUrl, type CanvasData, type CanvasNode, type Side } from './model';
import { NodeView, type NodeHooks } from './NodeView';
import './canvas.css';

type Gesture =
  | { kind: 'pan'; sx: number; sy: number; vx: number; vy: number }
  | { kind: 'pinch'; dist: number; mid: Point; world: Point; zoom: number }
  | {
      kind: 'move'; id: string; sx: number; sy: number; started: boolean; before: CanvasData; ids: Set<string>;
      origin: Map<string, Point>; primary: Rect; others: Rect[]; touchPan: boolean;
    }
  | { kind: 'resize'; id: string; dir: string; sx: number; sy: number; before: CanvasData; orig: Rect; others: Rect[] }
  | { kind: 'connect'; fromId: string; fromSide: Side; edgeId?: string; end?: 'from' | 'to'; sx: number; sy: number }
  | { kind: 'marquee'; sx: number; sy: number; base: Set<string>; started: boolean };

interface TempEdge {
  d: string;
  arrow: string | null;
}

function isEditable(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
}

/** Lowest zoom a board opens at on desktop without a saved viewport; below it card text is too small to read. Phones fit the whole board. */
const OPEN_MIN_ZOOM = 0.75;

const ALIGN_PATHS: Record<string, string> = {
  left: 'M4 3v18M8 7h10v4H8zM8 14h6v4H8z',
  hcenter: 'M12 3v18M6 7h12v4H6zM8 14h8v4H8z',
  right: 'M20 3v18M6 7h10v4H6zM10 14h6v4h-6z',
  top: 'M3 4h18M7 8h4v10H7zM14 8h4v6h-4z',
  vcenter: 'M3 12h18M7 6h4v12H7zM14 8h4v8h-4z',
  bottom: 'M3 20h18M7 6h4v10H7zM14 10h4v6h-4z',
  dh: 'M4 4v16M20 4v16M9 8h6v8H9z',
  dv: 'M4 4h16M4 20h16M8 9h8v6H8z',
};

function SvgIcon(props: { d: string; size?: number }) {
  return (
    <svg class="icon" width={props.size ?? 16} height={props.size ?? 16} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d={props.d} />
    </svg>
  );
}

function ToolButton(props: { class?: string; icon?: string; svg?: string; label: string; onClick: (e: MouseEvent) => void; active?: boolean; disabled?: boolean; children?: JSX.Element }) {
  return (
    <button
      type="button"
      class={`cv-tool ${props.class ?? ''}`}
      classList={{ 'is-active': props.active }}
      aria-label={props.label}
      title={props.label}
      disabled={props.disabled}
      data-cv-ui
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        props.onClick(e);
      }}
    >
      {props.svg ? <SvgIcon d={props.svg} /> : props.icon ? <Icon name={props.icon} size={17} /> : null}
      {props.children}
    </button>
  );
}

export default function CanvasView(props: { app: App; ctx: CanvasContext; leaf: Leaf }) {
  const app = props.app;
  const path = props.leaf.viewState().file ?? '';
  const c = new CanvasController(app, path);
  props.ctx.controllers.set(props.leaf.id, c);
  const mobile = () => app.workspace.isMobile();

  let root!: HTMLDivElement;
  let viewport!: HTMLDivElement;
  let world!: HTMLDivElement;
  let vpRect = { left: 0, top: 0 };

  const [inv, setInv] = createSignal(1);
  const [gestureKind, setGestureKind] = createSignal<string | null>(null);
  const [guides, setGuides] = createSignal<Guide[]>([]);
  const [temp, setTemp] = createSignal<TempEdge | null>(null);
  const [marquee, setMarquee] = createSignal<Rect | null>(null);
  const [spaceDown, setSpaceDown] = createSignal(false);
  const [palette, setPalette] = createSignal(false);
  const lite = createMemo(() => c.quantized().lite);
  const edgeGeo = createEdgeGeometry(c);

  const groupIds = createMemo(() => {
    const by = c.byId();
    return c.visibleNodes().filter((id) => by.get(id)?.type === 'group');
  }, [], { equals: (a, b) => a.length === b.length && a.every((v, i) => v === b[i]) });
  const cardIds = createMemo(() => {
    const by = c.byId();
    return c.visibleNodes().filter((id) => by.get(id)?.type !== 'group');
  }, [], { equals: (a, b) => a.length === b.length && a.every((v, i) => v === b[i]) });

  let gesture: Gesture | null = null;
  const pointers = new Map<number, Point>();
  let lastPointer: Point | null = null;
  let longPressTimer: ReturnType<typeof setTimeout> | undefined;
  let lastTap = { t: 0, id: '' as string | null, x: 0, y: 0 };
  let lastPointerType = 'mouse';
  let movingTimer: ReturnType<typeof setTimeout> | undefined;
  let lastZoom = 0;
  let persistTimer: ReturnType<typeof setTimeout> | undefined;

  const hooks: NodeHooks = {
    openFile: (file, subpath, newTab) => {
      if (mediaKind(file) === 'markdown' && subpath) void app.workspace.openLink(`${file}${subpath}`, c.path, { target: newTab ? 'tab' : 'current' });
      else void app.workspace.openFile(file, { target: newTab ? 'tab' : 'current' });
    },
    focusRoot: () => root?.focus({ preventScroll: true }),
  };

  // ------------------------------------------------------------ viewport rendering

  c.onViewport = () => {
    const { x, y, zoom } = c.vp;
    world.style.transform = `translate3d(${x}px, ${y}px, 0) scale(${zoom})`;
    let step = GRID * zoom;
    while (step < 14) step *= 4;
    viewport.style.backgroundSize = `${step}px ${step}px`;
    viewport.style.backgroundPosition = `${x}px ${y}px`;
    if (zoom !== lastZoom) {
      lastZoom = zoom;
      setInv(1 / zoom);
      root.style.setProperty('--cv-inv', String(1 / zoom));
      root.style.setProperty('--cv-dot-alpha', String(Math.min(1, Math.max(0.35, zoom))));
    }
    // A compositor layer only while moving keeps panning cheap without leaving text blurry afterwards.
    world.classList.add('is-moving');
    clearTimeout(movingTimer);
    movingTimer = setTimeout(() => world.classList.remove('is-moving'), 180);
    clearTimeout(persistTimer);
    persistTimer = setTimeout(() => props.leaf.patchState({ viewport: { ...c.vp } }), 500);
  };

  const local = (e: { clientX: number; clientY: number }): Point => ({ x: e.clientX - vpRect.left, y: e.clientY - vpRect.top });
  const worldAt = (e: { clientX: number; clientY: number }): Point => {
    const p = local(e);
    return c.toWorld(p.x, p.y);
  };
  const refreshRect = () => {
    const r = viewport.getBoundingClientRect();
    vpRect = { left: r.left, top: r.top };
    c.size = { width: r.width, height: r.height };
  };

  onMount(() => {
    refreshRect();
    const ro = new ResizeObserver(() => {
      refreshRect();
      c.updateQuantized();
    });
    ro.observe(viewport);
    const saved = props.leaf.viewState().state?.viewport as { x: number; y: number; zoom: number } | undefined;
    c.setViewport(saved && Number.isFinite(saved.zoom) ? saved : { x: c.size.width / 2, y: c.size.height / 2, zoom: 1 });
    void c.load().then(() => {
      if (!saved) c.zoomToFit(mobile() ? undefined : OPEN_MIN_ZOOM);
    });
    viewport.addEventListener('wheel', onWheel, { passive: false });
    const onCopy = (e: ClipboardEvent) => clipboard(e, 'copy');
    const onCut = (e: ClipboardEvent) => clipboard(e, 'cut');
    const onPaste = (e: ClipboardEvent) => clipboard(e, 'paste');
    document.addEventListener('copy', onCopy);
    document.addEventListener('cut', onCut);
    document.addEventListener('paste', onPaste);
    const onKeyUp = (e: KeyboardEvent) => e.key === ' ' && setSpaceDown(false);
    window.addEventListener('keyup', onKeyUp);
    const onBlur = () => setSpaceDown(false);
    window.addEventListener('blur', onBlur);
    onCleanup(() => {
      ro.disconnect();
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('copy', onCopy);
      document.removeEventListener('cut', onCut);
      document.removeEventListener('paste', onPaste);
      window.removeEventListener('keyup', onKeyUp);
    });
  });

  onCleanup(() => {
    clearTimeout(movingTimer);
    clearTimeout(persistTimer);
    clearTimeout(longPressTimer);
    props.ctx.controllers.delete(props.leaf.id);
    c.dispose();
  });

  // ------------------------------------------------------------ pointer input

  const otherRects = (exclude: Set<string>): Rect[] => {
    const nodes = c.doc().nodes;
    const q = c.quantized();
    return c.index().query({ x: q.x, y: q.y, width: q.w, height: q.h }).map((i) => nodes[i]).filter((n) => !exclude.has(n.id));
  };

  const startGesture = (g: Gesture) => {
    gesture = g;
    c.gestureActive = true;
    setGestureKind(g.kind);
  };

  const endGesture = () => {
    gesture = null;
    c.gestureActive = false;
    setGestureKind(null);
    setGuides([]);
    setTemp(null);
    setMarquee(null);
  };

  const cancelLongPress = () => clearTimeout(longPressTimer);

  const onPointerDown = (e: PointerEvent) => {
    const target = e.target as HTMLElement;
    lastPointerType = e.pointerType;
    if (target.closest('[data-cv-ui]') || isEditable(target)) return;
    if (target.closest('.cv-node.is-editing .cv-card')) return;
    refreshRect();
    root.focus({ preventScroll: true });
    setPalette(false);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointers.size === 2) {
      cancelLongPress();
      if (gesture?.kind === 'move' && gesture.started) c.endPreview(gesture.before);
      const [a, b] = [...pointers.values()];
      const mid = local({ clientX: (a.x + b.x) / 2, clientY: (a.y + b.y) / 2 });
      startGesture({ kind: 'pinch', dist: Math.hypot(a.x - b.x, a.y - b.y), mid, world: c.toWorld(mid.x, mid.y), zoom: c.vp.zoom });
      return;
    }
    if (pointers.size > 2) return;

    const touch = e.pointerType !== 'mouse';
    if (e.button === 1 || (e.button === 0 && spaceDown())) {
      e.preventDefault();
      viewport.setPointerCapture(e.pointerId);
      startGesture({ kind: 'pan', sx: e.clientX, sy: e.clientY, vx: c.vp.x, vy: c.vp.y });
      return;
    }
    if (e.button !== 0) return;

    const at = worldAt(e);
    if (touch) {
      longPressTimer = setTimeout(() => {
        if (!gesture || (gesture.kind === 'move' && gesture.started) || gesture.kind === 'pinch') return;
        endGesture();
        navigator.vibrate?.(8);
        openContextMenu({ x: e.clientX, y: e.clientY }, at);
      }, 500);
    }

    const resize = target.closest<HTMLElement>('[data-resize]');
    const connect = target.closest<HTMLElement>('[data-connect]');
    const nodeEl = target.closest<HTMLElement>('[data-node-id]');
    const edgeEnd = target.closest<SVGElement>('[data-edge-end]');
    const edgeEl = target.closest<HTMLElement | SVGElement>('[data-edge-id]');

    if (resize && nodeEl) {
      const id = nodeEl.dataset.nodeId!;
      const n = c.byId().get(id)!;
      viewport.setPointerCapture(e.pointerId);
      startGesture({ kind: 'resize', id, dir: resize.dataset.resize!, sx: at.x, sy: at.y, before: c.doc(), orig: { x: n.x, y: n.y, width: n.width, height: n.height }, others: otherRects(new Set([id])) });
      return;
    }
    if (connect && nodeEl) {
      viewport.setPointerCapture(e.pointerId);
      startGesture({ kind: 'connect', fromId: nodeEl.dataset.nodeId!, fromSide: connect.dataset.connect as Side, sx: e.clientX, sy: e.clientY });
      return;
    }
    if (edgeEnd) {
      const edgeId = edgeEnd.closest<SVGElement>('[data-edge-id]')!.dataset.edgeId!;
      const edge = c.edgeById().get(edgeId);
      if (edge) {
        const end = edgeEnd.dataset.edgeEnd as 'from' | 'to';
        const fixedId = end === 'to' ? edge.fromNode : edge.toNode;
        const info = edgeGeo().get(edgeId);
        const fixedNode = c.byId().get(fixedId)!;
        const fixedSide = (end === 'to' ? edge.fromSide : edge.toSide) ?? (info ? nearestSide(fixedNode, end === 'to' ? info.geo.p1 : info.geo.p2) : 'right');
        viewport.setPointerCapture(e.pointerId);
        startGesture({ kind: 'connect', fromId: fixedId, fromSide: fixedSide, edgeId, end, sx: e.clientX, sy: e.clientY });
        return;
      }
    }
    if (nodeEl) {
      const id = nodeEl.dataset.nodeId!;
      const node = c.byId().get(id);
      if (!node) return;
      const wasSelected = c.selection().has(id);
      if (e.shiftKey) {
        const next = new Set(c.selection());
        if (wasSelected) next.delete(id);
        else next.add(id);
        c.setSelection(next);
        c.setSelectedEdge(null);
        if (wasSelected) return;
      } else if (!wasSelected) c.select([id]);
      if (c.editing() && c.editing() !== id) c.setEditing(null);
      // Interactive media keep their own pointer handling once their card is selected.
      if (wasSelected && target.closest('audio, video, a, .cv-scroll input')) return;
      const ids = c.movingSet(c.selection());
      const origin = new Map<string, Point>();
      for (const n of c.doc().nodes) if (ids.has(n.id)) origin.set(n.id, { x: n.x, y: n.y });
      startGesture({
        kind: 'move', id, sx: e.clientX, sy: e.clientY, started: false, before: c.doc(), ids, origin,
        primary: { x: node.x, y: node.y, width: node.width, height: node.height }, others: [],
        touchPan: touch && !wasSelected,
      });
      if (touch && !wasSelected) {
        gesture = { kind: 'pan', sx: e.clientX, sy: e.clientY, vx: c.vp.x, vy: c.vp.y };
        setGestureKind('pan');
        lastTap = { ...lastTap };
      }
      return;
    }
    if (edgeEl) {
      c.selectEdge(edgeEl.dataset.edgeId!);
      return;
    }
    // Empty canvas: touch pans, mouse draws a marquee.
    if (!e.shiftKey) c.clearSelection();
    if (touch) {
      viewport.setPointerCapture(e.pointerId);
      startGesture({ kind: 'pan', sx: e.clientX, sy: e.clientY, vx: c.vp.x, vy: c.vp.y });
    } else {
      viewport.setPointerCapture(e.pointerId);
      startGesture({ kind: 'marquee', sx: e.clientX, sy: e.clientY, base: new Set(e.shiftKey ? c.selection() : []), started: false });
    }
  };

  const onPointerMove = (e: PointerEvent) => {
    lastPointer = { x: e.clientX, y: e.clientY };
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture;
    if (!g) return;
    if (g.kind === 'pinch') {
      const pts = [...pointers.values()];
      if (pts.length < 2) return;
      const [a, b] = pts;
      const mid = local({ clientX: (a.x + b.x) / 2, clientY: (a.y + b.y) / 2 });
      const zoom = Math.min(4, Math.max(0.05, g.zoom * (Math.hypot(a.x - b.x, a.y - b.y) / Math.max(1, g.dist))));
      c.setViewport({ x: mid.x - g.world.x * zoom, y: mid.y - g.world.y * zoom, zoom });
      return;
    }
    if (Math.hypot(e.clientX - ('sx' in g ? (g.kind === 'resize' ? e.clientX : g.sx) : 0), e.clientY - ('sy' in g ? (g.kind === 'resize' ? e.clientY : g.sy) : 0)) > 8) cancelLongPress();
    if (g.kind === 'pan') {
      c.setViewport({ x: g.vx + e.clientX - g.sx, y: g.vy + e.clientY - g.sy, zoom: c.vp.zoom });
      return;
    }
    if (g.kind === 'marquee') {
      if (!g.started && Math.hypot(e.clientX - g.sx, e.clientY - g.sy) < 4) return;
      g.started = true;
      const r = rectFromPoints(local({ clientX: g.sx, clientY: g.sy }), local(e));
      setMarquee(r);
      const a = c.toWorld(r.x, r.y);
      const ids = marqueeSelect(c.doc().nodes, { x: a.x, y: a.y, width: r.width / c.vp.zoom, height: r.height / c.vp.zoom });
      c.setSelection(new Set([...g.base, ...ids]));
      return;
    }
    if (g.kind === 'move') {
      if (!g.started) {
        if (Math.hypot(e.clientX - g.sx, e.clientY - g.sy) < 4) return;
        g.started = true;
        g.others = otherRects(g.ids);
        viewport.setPointerCapture(e.pointerId);
        c.setEditing(null);
      }
      let dx = (e.clientX - g.sx) / c.vp.zoom;
      let dy = (e.clientY - g.sy) / c.vp.zoom;
      if (c.snap() && !e.altKey) {
        const moved = { ...g.primary, x: g.primary.x + dx, y: g.primary.y + dy };
        const s = snapRect(moved, g.others, { grid: GRID, threshold: 8 / c.vp.zoom });
        dx += s.dx;
        dy += s.dy;
        setGuides(s.guides);
      } else setGuides([]);
      const by = g.origin;
      const d = c.doc();
      c.preview({
        nodes: d.nodes.map((n) => {
          const o = by.get(n.id);
          return o ? { ...n, x: Math.round(o.x + dx), y: Math.round(o.y + dy) } : n;
        }),
        edges: d.edges,
      });
      return;
    }
    if (g.kind === 'resize') {
      const p = worldAt(e);
      let { x, y, width, height } = g.orig;
      const right = x + width;
      const bottom = y + height;
      const min = 60;
      const snap = (v: number) => (c.snap() && !e.altKey ? snapValue(v, GRID) : v);
      if (g.dir.includes('e')) width = Math.max(min, snap(right + p.x - g.sx) - x);
      if (g.dir.includes('s')) height = Math.max(min, snap(bottom + p.y - g.sy) - y);
      if (g.dir.includes('w')) {
        const nx = Math.min(right - min, snap(x + p.x - g.sx));
        width = right - nx;
        x = nx;
      }
      if (g.dir.includes('n')) {
        const ny = Math.min(bottom - min, snap(y + p.y - g.sy));
        height = bottom - ny;
        y = ny;
      }
      c.updateNodes(new Map([[g.id, { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) }]]), undefined, true);
      return;
    }
    if (g.kind === 'connect') {
      const from = c.byId().get(g.fromId);
      if (!from) return;
      const p = worldAt(e);
      const over = hitTest(c.doc().nodes, p);
      const p1 = anchor(from, g.fromSide);
      let geo;
      if (over && over.id !== g.fromId) {
        const side = nearestSide(over, p);
        geo = edgeGeometry(p1, g.fromSide, anchor(over, side), side);
      } else geo = edgeGeometry(p1, g.fromSide, p, null);
      const showArrow = g.end === 'from' ? false : true;
      setTemp({ d: geo.d, arrow: showArrow ? `${geo.p2.x},${geo.p2.y},${geo.endDir.x},${geo.endDir.y}` : null });
    }
  };

  const onPointerUp = (e: PointerEvent) => {
    pointers.delete(e.pointerId);
    cancelLongPress();
    const g = gesture;
    if (!g) return;
    if (g.kind === 'pinch') {
      if (pointers.size === 0) endGesture();
      else {
        const [p] = [...pointers.values()];
        gesture = { kind: 'pan', sx: p.x, sy: p.y, vx: c.vp.x, vy: c.vp.y };
      }
      return;
    }
    if (g.kind === 'move') {
      if (g.started) c.endPreview(g.before);
      else if (e.pointerType !== 'mouse') handleTap(e, g.id);
      endGesture();
      return;
    }
    if (g.kind === 'pan') {
      const moved = Math.hypot(e.clientX - g.sx, e.clientY - g.sy) > 6;
      const nodeEl = (e.target as HTMLElement).closest?.<HTMLElement>('[data-node-id]');
      endGesture();
      if (!moved && e.pointerType !== 'mouse') {
        if (nodeEl) {
          c.select([nodeEl.dataset.nodeId!]);
          handleTap(e, nodeEl.dataset.nodeId!);
        } else handleTap(e, null);
      }
      return;
    }
    if (g.kind === 'resize') {
      c.endPreview(g.before);
      endGesture();
      return;
    }
    if (g.kind === 'marquee') {
      endGesture();
      return;
    }
    if (g.kind === 'connect') {
      finishConnect(g, e);
      endGesture();
    }
  };

  const handleTap = (e: PointerEvent, id: string | null) => {
    const now = performance.now();
    const p = { x: e.clientX, y: e.clientY };
    if (now - lastTap.t < 320 && lastTap.id === id && Math.hypot(p.x - lastTap.x, p.y - lastTap.y) < 24) {
      lastTap = { t: 0, id: null, x: 0, y: 0 };
      activate(id, worldAt(e));
      return;
    }
    lastTap = { t: now, id, ...p };
  };

  const finishConnect = (g: Extract<Gesture, { kind: 'connect' }>, e: PointerEvent) => {
    const p = worldAt(e);
    const from = c.byId().get(g.fromId);
    if (!from) return;
    const over = hitTest(c.doc().nodes, p);
    const dragged = Math.hypot(e.clientX - g.sx, e.clientY - g.sy) > 6;
    if (!dragged) return;
    if (g.edgeId) {
      if (!over) return;
      const side = nearestSide(over, p);
      c.updateEdge(g.edgeId, g.end === 'to' ? { toNode: over.id, toSide: side } : { fromNode: over.id, fromSide: side });
      return;
    }
    if (over && over.id !== g.fromId) {
      const e2 = c.addEdge({ fromNode: g.fromId, fromSide: g.fromSide, toNode: over.id, toSide: nearestSide(over, p) });
      c.selectEdge(e2.id);
      return;
    }
    if (over) return;
    // Dropping on empty canvas creates a card there, joined to the source.
    const toSide = sideFacing(anchor(from, g.fromSide), p);
    const size = { width: 260, height: 140 };
    let x = p.x - size.width / 2;
    let y = p.y - size.height / 2;
    if (toSide === 'left') x = p.x;
    if (toSide === 'right') x = p.x - size.width;
    if (toSide === 'top') y = p.y;
    if (toSide === 'bottom') y = p.y - size.height;
    const taken = c.takenIds();
    const node: CanvasNode = { id: newId(taken), type: 'text', text: '', x: Math.round(x), y: Math.round(y), ...size };
    taken.add(node.id);
    c.addNodes([node], [{ id: newId(taken), fromNode: g.fromId, fromSide: g.fromSide, toNode: node.id, toSide }]);
    c.setEditing(node.id);
  };

  /** Double-click or double-tap: edit a card, open a file, or create a card on empty canvas. */
  const activate = (id: string | null, at: Point) => {
    if (!id) {
      const n = c.createNode('text', at);
      c.setEditing(n.id);
      return;
    }
    const n = c.byId().get(id);
    if (!n) return;
    c.select([id]);
    if (n.type === 'text') c.setEditing(id);
    else if (n.type === 'group') c.setEditing(`label:${id}`);
    else if (n.type === 'file') hooks.openFile(String(n.file), n.subpath as string | undefined, false);
  };

  const onDblClick = (e: MouseEvent) => {
    if (lastPointerType !== 'mouse') return;
    const t = e.target as HTMLElement;
    if (t.closest('[data-cv-ui]') || isEditable(t)) return;
    if (t.closest('.cv-node.is-editing')) return;
    const edgeEl = t.closest<HTMLElement | SVGElement>('[data-edge-id]');
    if (edgeEl) {
      c.selectEdge(edgeEl.dataset.edgeId!);
      c.setEditing(`edge:${edgeEl.dataset.edgeId}`);
      return;
    }
    const nodeEl = t.closest<HTMLElement>('[data-node-id]');
    activate(nodeEl?.dataset.nodeId ?? null, worldAt(e));
  };

  const onWheel = (e: WheelEvent) => {
    const t = e.target as HTMLElement;
    if (isEditable(t)) return;
    if (!e.ctrlKey && !e.metaKey) {
      const scroller = t.closest<HTMLElement>('.cv-node.is-selected .cv-scroll');
      if (scroller && scroller.scrollHeight > scroller.clientHeight + 1) return;
    }
    e.preventDefault();
    refreshRect();
    const scale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? c.size.height : 1;
    if (e.ctrlKey || e.metaKey) {
      const p = local(e);
      c.zoomAt(p.x, p.y, Math.exp(-e.deltaY * scale * (e.ctrlKey && !e.metaKey && Math.abs(e.deltaY) < 50 ? 0.01 : 0.0025)));
    } else c.panBy(-e.deltaX * scale, -e.deltaY * scale);
  };

  // ------------------------------------------------------------ keyboard and clipboard

  const onKeyDown = (e: KeyboardEvent) => {
    if (isEditable(e.target)) return;
    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();
    let handled = true;
    if (e.key === ' ') setSpaceDown(true);
    else if (e.key === 'Delete' || e.key === 'Backspace') c.deleteSelection();
    else if (e.key === 'Escape') c.clearSelection();
    else if (e.key === 'Enter' && !mod) {
      const sel = c.selectedNodes();
      if (c.selectedEdge()) c.setEditing(`edge:${c.selectedEdge()}`);
      else if (sel.length === 1) activate(sel[0].id, { x: 0, y: 0 });
      else handled = false;
    } else if (mod && key === 'z') e.shiftKey ? c.redo() : c.undo();
    else if (mod && key === 'y') c.redo();
    else if (mod && key === 'a') c.select(c.doc().nodes.map((n) => n.id));
    else if (mod && key === 'd') c.duplicateSelection();
    else if (mod && key === 'g') c.groupSelection();
    else if (e.shiftKey && e.code === 'Digit1') c.zoomToFit();
    else if (e.shiftKey && e.code === 'Digit2') c.zoomToSelection();
    else if (!mod && (e.key === '=' || e.key === '+')) zoomBy(1.25);
    else if (!mod && e.key === '-') zoomBy(0.8);
    else if (e.key.startsWith('Arrow') && c.selection().size) {
      const step = e.shiftKey ? GRID * 5 : c.snap() ? GRID : 1;
      const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key] ?? [0, 0];
      c.nudge(d[0], d[1]);
    } else handled = false;
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  const pointerWorld = (): Point => {
    if (lastPointer) {
      const r = viewport.getBoundingClientRect();
      if (lastPointer.x >= r.left && lastPointer.x <= r.right && lastPointer.y >= r.top && lastPointer.y <= r.bottom) return worldAt({ clientX: lastPointer.x, clientY: lastPointer.y });
    }
    return c.viewCenter();
  };

  const clipboard = (e: ClipboardEvent, kind: 'copy' | 'cut' | 'paste') => {
    const active = document.activeElement;
    if (!root.contains(active) || isEditable(active)) return;
    if (kind !== 'paste') {
      const data = c.copyText();
      if (!data || !e.clipboardData) return;
      e.preventDefault();
      e.clipboardData.setData(CanvasController.CLIP_MIME, data.json);
      e.clipboardData.setData('text/plain', data.plain);
      if (kind === 'cut') c.deleteSelection();
      return;
    }
    const dt = e.clipboardData;
    if (!dt) return;
    e.preventDefault();
    const at = pointerWorld();
    const json = dt.getData(CanvasController.CLIP_MIME);
    if (json && c.pasteFragment(json, at)) return;
    if (dt.files.length) {
      void dropFiles([...dt.files], at);
      return;
    }
    const text = dt.getData('text/plain');
    if (!text) return;
    if (c.pasteFragment(text, at)) return;
    placeText(text, at);
  };

  /** Places dropped or pasted text: a vault path becomes a file card, a URL a link card. */
  const placeText = (text: string, at: Point) => {
    const trimmed = text.trim();
    const lines = trimmed.split('\n').map((l) => l.trim()).filter(Boolean);
    const paths = lines.map((l) => resolveVaultPath(l)).filter((p): p is string => !!p);
    if (paths.length && paths.length === lines.length) return placeFiles(paths, at);
    const url = /^\S+$/.test(trimmed) ? safeHttpUrl(trimmed) : null;
    if (url) {
      c.createNode('link', at, { url });
      return;
    }
    c.createNode('text', at, { text: trimmed });
  };

  const resolveVaultPath = (s: string): string | null => {
    const clean = s.replace(/^\[\[|\]\]$/g, '');
    if (app.vault.get(clean)) return clean;
    const r = app.metadata.resolve(clean, c.path);
    return r && app.vault.get(r) ? r : null;
  };

  const placeFiles = (paths: string[], at: Point) => {
    const files: string[] = [];
    for (const p of paths) {
      const entry = app.vault.get(p);
      if (!entry) continue;
      if (entry.isFolder) for (const f of app.vault.files()) { if (f.path.startsWith(`${p}/`)) files.push(f.path); }
      else files.push(p);
    }
    if (!files.length) return;
    const taken = c.takenIds();
    const nodes: CanvasNode[] = [];
    let x = at.x;
    for (const f of files.slice(0, 60)) {
      const size = defaultSize('file', f);
      const id = newId(taken);
      taken.add(id);
      nodes.push({ id, type: 'file', file: f, x: Math.round(x - (nodes.length ? 0 : size.width / 2)), y: Math.round(at.y - size.height / 2), ...size });
      x = nodes[nodes.length - 1].x + size.width + 40;
    }
    c.addNodes(nodes);
  };

  const dropFiles = async (files: File[], at: Point) => {
    const paths: string[] = [];
    for (const f of files) {
      try {
        const entry = await app.files.saveAttachment(f.name, new Uint8Array(await f.arrayBuffer()), c.path, 'drop');
        paths.push(entry.path);
      } catch (err) {
        app.ui.notice(`Could not add "${f.name}": ${(err as Error).message}`, { kind: 'error' });
      }
    }
    placeFiles(paths, at);
  };

  const onDragOver = (e: DragEvent) => {
    const types = e.dataTransfer?.types ?? [];
    if (types.includes('application/x-tessera-path') || types.includes('text/plain') || types.includes('Files') || types.includes('text/uri-list')) {
      e.preventDefault();
      e.dataTransfer!.dropEffect = 'copy';
    }
  };

  const onDrop = (e: DragEvent) => {
    const dt = e.dataTransfer;
    if (!dt) return;
    e.preventDefault();
    refreshRect();
    const at = worldAt(e);
    const vaultPath = dt.getData('application/x-tessera-path');
    if (vaultPath) return placeFiles(vaultPath.split('\n').filter(Boolean), at);
    if (dt.files.length) return void dropFiles([...dt.files], at);
    const text = dt.getData('text/plain') || dt.getData('text/uri-list');
    if (text) placeText(text, at);
  };

  // ------------------------------------------------------------ actions and menus

  const zoomBy = (f: number) => c.zoomAt(c.size.width / 2, c.size.height / 2, f);

  const nextSpot = (): Point => {
    const center = c.viewCenter();
    const p = { ...center };
    for (let i = 0; i < 20 && c.doc().nodes.some((n) => Math.abs(n.x + n.width / 2 - p.x) < 20 && Math.abs(n.y + n.height / 2 - p.y) < 20); i++) {
      p.x += 30;
      p.y += 30;
    }
    return p;
  };

  const addText = (at = nextSpot()) => {
    const n = c.createNode('text', at);
    c.setEditing(n.id);
  };

  const pickFile = (at: Point, filter: (e: VaultEntry) => boolean, placeholder: string) => {
    app.ui.suggest<VaultEntry>({
      placeholder,
      items: (q) => {
        const query = q.trim().toLowerCase();
        const files = app.vault.files().filter((f) => filter(f) && f.path !== c.path);
        if (!query) return files.sort((a, b) => b.stat.mtime - a.stat.mtime).slice(0, 50);
        const scored: [VaultEntry, number][] = [];
        for (const f of files) {
          const p = f.path.toLowerCase();
          const i = f.name.toLowerCase().indexOf(query);
          if (i >= 0) scored.push([f, i === 0 ? 0 : 1]);
          else if (p.includes(query)) scored.push([f, 2]);
        }
        return scored.sort((a, b) => a[1] - b[1] || a[0].path.length - b[0].path.length).slice(0, 50).map((s) => s[0]);
      },
      render: (f) => (
        <div class="cv-suggest-item">
          <span class="cv-suggest-name">{f.ext === 'md' ? f.stem : f.name}</span>
          <Show when={f.path.includes('/')}>
            <span class="cv-suggest-path">{f.path.slice(0, f.path.lastIndexOf('/'))}</span>
          </Show>
        </div>
      ),
      onChoose: (f) => placeFiles([f.path], at),
      emptyText: 'No matching files',
      instructions: [{ key: '↵', label: 'to place on canvas' }],
    });
  };
  const addNote = (at = nextSpot()) => pickFile(at, (f) => f.ext !== 'canvas', 'Find a note or file to place');
  const addMedia = (at = nextSpot()) => pickFile(at, (f) => ['image', 'audio', 'video', 'pdf'].includes(mediaKind(f.path)), 'Find an image, audio, video or PDF');
  const addLink = async (at = nextSpot()) => {
    const v = await app.ui.prompt({ title: 'Add web page', placeholder: 'https://example.com', confirmLabel: 'Add' });
    const input = v?.trim();
    if (!input) return;
    const url = safeHttpUrl(/^[a-z][a-z0-9+.-]*:/i.test(input) ? input : `https://${input}`);
    if (!url) {
      app.ui.notice('Only http and https web pages can be added.', { kind: 'error' });
      return;
    }
    c.createNode('link', at, { url });
  };
  const addGroup = (at = nextSpot()) => {
    if (c.selection().size) return c.groupSelection();
    const n = c.createNode('group', at, { label: 'Group' });
    c.setEditing(`label:${n.id}`);
  };

  const colorItems = (current: string | undefined): MenuItem[] => [
    { label: 'No color', checked: !current, onClick: () => c.setColor(undefined) },
    ...PRESET_COLORS.map((p) => ({ label: p.name, checked: current === p.id, onClick: () => c.setColor(p.id) })),
    { label: 'Custom color', onClick: () => customColor() },
  ];

  const customColor = () => {
    const input = document.createElement('input');
    input.type = 'color';
    input.style.position = 'fixed';
    input.style.opacity = '0';
    input.style.pointerEvents = 'none';
    document.body.append(input);
    input.addEventListener('change', () => {
      c.setColor(input.value);
      input.remove();
    });
    input.addEventListener('blur', () => setTimeout(() => input.remove(), 1000));
    input.click();
  };

  const alignItems = (): MenuItem[] => [
    { label: 'Align left', onClick: () => c.alignSelection('left') },
    { label: 'Align horizontal centers', onClick: () => c.alignSelection('hcenter') },
    { label: 'Align right', onClick: () => c.alignSelection('right') },
    { type: 'separator' },
    { label: 'Align top', onClick: () => c.alignSelection('top') },
    { label: 'Align vertical centers', onClick: () => c.alignSelection('vcenter') },
    { label: 'Align bottom', onClick: () => c.alignSelection('bottom') },
    { type: 'separator' },
    { label: 'Distribute horizontally', disabled: c.selection().size < 3, onClick: () => c.distributeSelection('h') },
    { label: 'Distribute vertically', disabled: c.selection().size < 3, onClick: () => c.distributeSelection('v') },
  ];

  const nodeMenu = (n: CanvasNode): MenuItem[] => {
    const multi = c.selection().size > 1;
    const items: MenuItem[] = [];
    if (!multi && n.type === 'text') {
      items.push({ label: 'Edit', icon: 'pencil', onClick: () => c.setEditing(n.id) });
      items.push({ label: 'Convert to file', icon: 'file-plus', onClick: () => void c.convertToFile(n.id) });
    }
    if (!multi && n.type === 'file') {
      items.push({ label: 'Open', icon: 'external-link', onClick: () => hooks.openFile(String(n.file), n.subpath as string | undefined, false) });
      items.push({ label: 'Open in new tab', icon: 'plus', onClick: () => hooks.openFile(String(n.file), n.subpath as string | undefined, true) });
    }
    const safeUrl = n.type === 'link' ? safeHttpUrl(n.url) : null;
    if (!multi && safeUrl) items.push({ label: 'Open in browser', icon: 'globe', onClick: () => window.open(safeUrl, '_blank', 'noopener,noreferrer') });
    if (!multi && n.type === 'group') items.push({ label: 'Rename group', icon: 'pencil', onClick: () => c.setEditing(`label:${n.id}`) });
    if (items.length) items.push({ type: 'separator' });
    items.push({ label: 'Color', icon: 'palette', submenu: colorItems(multi ? undefined : (n.color as string | undefined)) });
    if (multi) items.push({ label: 'Align and distribute', icon: 'align-left', submenu: alignItems() });
    items.push(
      { label: 'Bring to front', icon: 'arrow-up', onClick: () => c.reorder('front') },
      { label: 'Send to back', icon: 'arrow-down', onClick: () => c.reorder('back') },
      { label: 'Group selection', icon: 'square', hotkey: 'Mod+G', onClick: () => c.groupSelection() },
      { label: 'Duplicate', icon: 'copy', hotkey: 'Mod+D', onClick: () => c.duplicateSelection() },
      { label: 'Zoom to selection', icon: 'zoom-in', hotkey: 'Shift+2', onClick: () => c.zoomToSelection() },
      { type: 'separator' },
      { label: 'Delete', icon: 'trash-2', danger: true, onClick: () => c.deleteSelection() },
    );
    return items;
  };

  const edgeMenu = (id: string): MenuItem[] => {
    const e = c.edgeById().get(id);
    if (!e) return [];
    const dir = e.fromEnd === 'arrow' ? 'both' : (e.toEnd ?? 'arrow') === 'none' ? 'none' : 'one';
    const setDir = (d: 'none' | 'one' | 'both') =>
      c.updateEdge(id, d === 'none' ? { fromEnd: undefined, toEnd: 'none' } : d === 'one' ? { fromEnd: undefined, toEnd: undefined } : { fromEnd: 'arrow', toEnd: undefined });
    return [
      { label: e.label ? 'Edit label' : 'Add label', icon: 'type', onClick: () => c.setEditing(`edge:${id}`) },
      { label: 'Color', icon: 'palette', submenu: colorItems(e.color) },
      {
        label: 'Direction', icon: 'arrow-right', submenu: [
          { label: 'No arrows', checked: dir === 'none', onClick: () => setDir('none') },
          { label: 'One way', checked: dir === 'one', onClick: () => setDir('one') },
          { label: 'Both ways', checked: dir === 'both', onClick: () => setDir('both') },
        ],
      },
      {
        label: 'Reverse', icon: 'repeat', onClick: () =>
          c.updateEdge(id, { fromNode: e.toNode, toNode: e.fromNode, fromSide: e.toSide, toSide: e.fromSide, fromEnd: e.toEnd === 'none' ? undefined : e.toEnd === undefined ? 'arrow' : e.toEnd, toEnd: e.fromEnd === 'arrow' ? undefined : 'none' }),
      },
      { type: 'separator' },
      { label: 'Delete', icon: 'trash-2', danger: true, onClick: () => c.deleteSelection() },
    ];
  };

  const canvasMenu = (at: Point): MenuItem[] => [
    { label: 'Add card', icon: 'type', onClick: () => addText(at) },
    { label: 'Add note from vault', icon: 'file-text', onClick: () => addNote(at) },
    { label: 'Add media from vault', icon: 'image', onClick: () => addMedia(at) },
    { label: 'Add web page', icon: 'globe', onClick: () => void addLink(at) },
    { label: 'Add group', icon: 'square', onClick: () => addGroup(at) },
    { type: 'separator' },
    { label: 'Select all', hotkey: 'Mod+A', onClick: () => c.select(c.doc().nodes.map((n) => n.id)) },
    { label: 'Zoom to fit', icon: 'maximize-2', hotkey: 'Shift+1', onClick: () => c.zoomToFit() },
    { label: 'Snap to grid and cards', checked: c.snap(), onClick: () => c.setSnapPersisted(!c.snap()) },
  ];

  const openContextMenu = (screen: Point, at: Point, target?: HTMLElement) => {
    const el = target ?? (document.elementFromPoint(screen.x, screen.y) as HTMLElement | null);
    const nodeEl = el?.closest<HTMLElement>('[data-node-id]');
    const edgeEl = el?.closest<HTMLElement | SVGElement>('[data-edge-id]');
    if (nodeEl) {
      const id = nodeEl.dataset.nodeId!;
      if (!c.selection().has(id)) c.select([id]);
      const n = c.byId().get(id);
      if (n) app.ui.menu(nodeMenu(n), screen);
    } else if (edgeEl) {
      c.selectEdge(edgeEl.dataset.edgeId!);
      app.ui.menu(edgeMenu(edgeEl.dataset.edgeId!), screen);
    } else app.ui.menu(canvasMenu(at), screen);
  };

  const onContextMenu = (e: MouseEvent) => {
    const t = e.target as HTMLElement;
    if (isEditable(t) || t.closest('[data-cv-ui]')) return;
    e.preventDefault();
    if (lastPointerType !== 'mouse') return;
    refreshRect();
    openContextMenu({ x: e.clientX, y: e.clientY }, worldAt(e), t);
  };

  // ------------------------------------------------------------ selection bar

  const selBounds = createMemo(() => {
    c.doc();
    const sel = c.selection();
    if (!sel.size) return null;
    return bounds(c.selectedNodes());
  });
  const single = createMemo(() => {
    const s = c.selectedNodes();
    return s.length === 1 ? s[0] : null;
  });
  const selColor = createMemo(() => {
    const e = c.selectedEdge();
    if (e) return c.edgeById().get(e)?.color;
    return single()?.color as string | undefined;
  });
  const edgeMid = createMemo(() => {
    const e = c.selectedEdge();
    return e ? edgeGeo().get(e)?.geo.mid ?? null : null;
  });
  const barAnchor = createMemo<Point | null>(() => {
    if (gestureKind() || c.editing()) return null;
    const b = selBounds();
    if (b) return { x: b.x + b.width / 2, y: b.y };
    return edgeMid();
  });

  const pickColor = (id: string | undefined) => {
    c.setColor(id);
    setPalette(false);
  };

  const SelectionBar = () => (
    <Show when={barAnchor()}>
      {(p) => (
        <div class="cv-selbar" data-cv-ui style={{ transform: `translate(${p().x}px, ${p().y}px) scale(${inv()})` }} onPointerDown={(e) => e.stopPropagation()}>
          <div class="cv-selbar-inner">
            <Show when={palette()}>
              <div class="cv-swatches">
                <button type="button" class="cv-swatch cv-swatch-none" classList={{ 'is-on': !selColor() }} aria-label="No color" title="No color" onClick={() => pickColor(undefined)} />
                <For each={PRESET_COLORS}>
                  {(pc) => (
                    <button type="button" class="cv-swatch" classList={{ 'is-on': selColor() === pc.id }} style={{ '--sw': `var(${pc.cssVar})` }} aria-label={pc.name} title={pc.name} onClick={() => pickColor(pc.id)} />
                  )}
                </For>
                <label class="cv-swatch cv-swatch-custom" title="Custom color" classList={{ 'is-on': !!selColor()?.startsWith('#') }} style={{ '--sw': selColor()?.startsWith('#') ? selColor() : undefined }}>
                  <input type="color" value={selColor()?.startsWith('#') ? selColor() : '#888888'} onChange={(e) => pickColor(e.currentTarget.value)} />
                </label>
              </div>
              <span class="cv-sep" />
            </Show>
            <ToolButton icon="palette" label="Color" active={palette()} onClick={() => setPalette(!palette())}>
              <span class="cv-color-dot" style={{ background: colorCss(selColor()) }} classList={{ 'is-empty': !colorCss(selColor()) }} />
            </ToolButton>
            <Show when={c.selectedEdge()}>
              <ToolButton icon="type" label="Edit label" onClick={() => c.setEditing(`edge:${c.selectedEdge()}`)} />
              <ToolButton icon="arrow-right" label="Direction" onClick={(e) => app.ui.menu(edgeMenu(c.selectedEdge()!).filter((i) => 'label' in i && i.label === 'Direction').flatMap((i) => ('submenu' in i && i.submenu) || []), e)} />
            </Show>
            <Show when={single()?.type === 'text'}>
              <ToolButton icon="pencil" label="Edit" onClick={() => c.setEditing(single()!.id)} />
            </Show>
            <Show when={single()?.type === 'file'}>
              <ToolButton icon="external-link" label="Open" onClick={(e) => hooks.openFile(String(single()!.file), single()!.subpath as string | undefined, e.metaKey || e.ctrlKey)} />
            </Show>
            <Show when={c.selection().size > 1}>
              <ToolButton svg={ALIGN_PATHS.left} label="Align left" onClick={() => c.alignSelection('left')} />
              <ToolButton svg={ALIGN_PATHS.top} label="Align top" onClick={() => c.alignSelection('top')} />
              <ToolButton svg={ALIGN_PATHS.dh} label="More alignment" onClick={(e) => app.ui.menu(alignItems(), e)} />
            </Show>
            <Show when={c.selection().size > 0}>
              <ToolButton icon="copy" label="Duplicate" onClick={() => c.duplicateSelection()} />
            </Show>
            <ToolButton icon="trash-2" label="Delete" onClick={() => c.deleteSelection()} />
            <ToolButton
              icon="ellipsis"
              label="More"
              onClick={(e) => {
                const s = c.selectedNodes();
                if (c.selectedEdge()) app.ui.menu(edgeMenu(c.selectedEdge()!), e);
                else if (s.length) app.ui.menu(nodeMenu(s[0]), e);
              }}
            />
          </div>
        </div>
      )}
    </Show>
  );

  const tempArrow = createMemo(() => {
    const t = temp();
    if (!t?.arrow) return null;
    const [x, y, dx, dy] = t.arrow.split(',').map(Number);
    const size = 11;
    const bx = x - dx * size;
    const by = y - dy * size;
    return `${x},${y} ${bx - dy * 5.5},${by + dx * 5.5} ${bx + dy * 5.5},${by - dx * 5.5}`;
  });

  return (
    <div
      ref={root}
      class="cv-root"
      classList={{ 'cv-mobile': mobile(), 'is-space': spaceDown(), [`is-${gestureKind()}`]: !!gestureKind() }}
      tabindex={0}
      onKeyDown={onKeyDown}
    >
      <div
        ref={viewport}
        class="cv-viewport"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDblClick={onDblClick}
        onContextMenu={onContextMenu}
        onDragOver={onDragOver}
        onDrop={onDrop}
      >
        <div ref={world} class="cv-world">
          <div class="cv-layer">
            <For each={groupIds()}>{(id) => <NodeView c={c} ctx={props.ctx} id={id} lite={lite} hooks={hooks} />}</For>
          </div>
          <svg class="cv-edges" width="1" height="1">
            <For each={c.visibleEdges()}>{(id) => <EdgeView c={c} id={id} geo={edgeGeo} inv={inv} />}</For>
            <Show when={temp()}>
              {(t) => (
                <g class="cv-edge is-temp">
                  <path class="cv-edge-line" d={t().d} />
                  <Show when={tempArrow()}>{(a) => <polygon class="cv-edge-arrow" points={a()} />}</Show>
                </g>
              )}
            </Show>
          </svg>
          <div class="cv-layer">
            <For each={cardIds()}>{(id) => <NodeView c={c} ctx={props.ctx} id={id} lite={lite} hooks={hooks} />}</For>
          </div>
          <div class="cv-layer cv-labels">
            <For each={c.visibleEdges()}>{(id) => <EdgeLabel c={c} id={id} geo={edgeGeo} onDone={hooks.focusRoot} />}</For>
          </div>
          <svg class="cv-guides" width="1" height="1">
            <For each={guides()}>
              {(g) =>
                g.axis === 'x' ? (
                  <line x1={g.pos} x2={g.pos} y1={g.from - 24} y2={g.to + 24} style={{ 'stroke-width': `${inv()}px` }} />
                ) : (
                  <line y1={g.pos} y2={g.pos} x1={g.from - 24} x2={g.to + 24} style={{ 'stroke-width': `${inv()}px` }} />
                )
              }
            </For>
          </svg>
          <SelectionBar />
        </div>
        <Show when={marquee()}>
          {(m) => <div class="cv-marquee" style={{ left: `${m().x}px`, top: `${m().y}px`, width: `${m().width}px`, height: `${m().height}px` }} />}
        </Show>
      </div>

      <Show when={c.loaded() && !c.doc().nodes.length && !c.error()}>
        <div class="cv-empty">
          <div class="cv-empty-mark" aria-hidden="true">
            <span /><span /><span />
          </div>
          <div class="cv-empty-title">An empty canvas</div>
          <div class="cv-empty-text">{mobile() ? 'Double-tap anywhere to write a card, or add one below.' : 'Double-click anywhere to write a card, or drag notes in from the file explorer.'}</div>
        </div>
      </Show>

      <Show when={c.error()}>
        <div class="cv-error" data-cv-ui>
          <Icon name="info" size={16} />
          <span>{c.error()}</span>
        </div>
      </Show>

      <div class="cv-toolbar" data-cv-ui role="toolbar" aria-label="Canvas tools">
        <div class="cv-toolgroup">
          <ToolButton icon="type" label="Add card" onClick={() => addText()} />
          <ToolButton icon="file-text" label="Add note from vault" onClick={() => addNote()} />
          <ToolButton icon="image" label="Add media from vault" onClick={() => addMedia()} />
          <ToolButton icon="globe" label="Add web page" onClick={() => void addLink()} />
          <ToolButton icon="square" label="Add group" onClick={() => addGroup()} />
        </div>
        <span class="cv-sep" />
        <div class="cv-toolgroup">
          <ToolButton icon="undo-2" label="Undo" disabled={(c.historyTick(), !c.history.canUndo())} onClick={() => c.undo()} />
          <ToolButton icon="redo-2" label="Redo" disabled={(c.historyTick(), !c.history.canRedo())} onClick={() => c.redo()} />
        </div>
        <span class="cv-sep" />
        <div class="cv-toolgroup">
          <ToolButton class="cv-desktop-only" icon="zoom-out" label="Zoom out" onClick={() => zoomBy(0.8)} />
          <button type="button" class="cv-zoom cv-desktop-only" data-cv-ui title="Reset zoom" onPointerDown={(e) => e.stopPropagation()} onClick={() => c.zoomAt(c.size.width / 2, c.size.height / 2, 1 / c.vp.zoom)}>
            {c.zoomLabel()}%
          </button>
          <ToolButton class="cv-desktop-only" icon="zoom-in" label="Zoom in" onClick={() => zoomBy(1.25)} />
          <ToolButton icon="maximize-2" label="Zoom to fit (Shift+1)" onClick={() => c.zoomToFit()} />
          <ToolButton icon="grid-2x2" label={c.snap() ? 'Snapping on' : 'Snapping off'} active={c.snap()} onClick={() => c.setSnapPersisted(!c.snap())} />
        </div>
      </div>
    </div>
  );
}
