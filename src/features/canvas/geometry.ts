import type { CanvasNode, Side } from './model';

export interface Point {
  x: number;
  y: number;
}
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function center(r: Rect): Point {
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
}

/** Midpoint of a node side, where edges attach. */
export function anchor(r: Rect, side: Side): Point {
  switch (side) {
    case 'top':
      return { x: r.x + r.width / 2, y: r.y };
    case 'bottom':
      return { x: r.x + r.width / 2, y: r.y + r.height };
    case 'left':
      return { x: r.x, y: r.y + r.height / 2 };
    case 'right':
      return { x: r.x + r.width, y: r.y + r.height / 2 };
  }
}

export function normal(side: Side): Point {
  return side === 'top' ? { x: 0, y: -1 } : side === 'bottom' ? { x: 0, y: 1 } : side === 'left' ? { x: -1, y: 0 } : { x: 1, y: 0 };
}

export function opposite(side: Side): Side {
  return side === 'top' ? 'bottom' : side === 'bottom' ? 'top' : side === 'left' ? 'right' : 'left';
}

/** Sides to use when an edge does not name them: the pair that faces the other node. */
export function autoSides(a: Rect, b: Rect): [Side, Side] {
  const ca = center(a);
  const cb = center(b);
  const dx = cb.x - ca.x;
  const dy = cb.y - ca.y;
  if (Math.abs(dx) / (a.width + b.width) >= Math.abs(dy) / (a.height + b.height)) return dx >= 0 ? ['right', 'left'] : ['left', 'right'];
  return dy >= 0 ? ['bottom', 'top'] : ['top', 'bottom'];
}

/** Side of `r` closest to point `p`, for dropping an edge end onto a node. */
export function nearestSide(r: Rect, p: Point): Side {
  const d: [Side, number][] = [
    ['top', Math.abs(p.y - r.y)],
    ['bottom', Math.abs(p.y - (r.y + r.height))],
    ['left', Math.abs(p.x - r.x)],
    ['right', Math.abs(p.x - (r.x + r.width))],
  ];
  d.sort((a, b) => a[1] - b[1]);
  return d[0][0];
}

/** Side a free end (pointer) arrives from, given the start point. */
export function sideFacing(from: Point, to: Point): Side {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? 'left' : 'right';
  return dy >= 0 ? 'top' : 'bottom';
}

export interface EdgeGeometry {
  /** SVG path data of a cubic bezier. */
  d: string;
  p1: Point;
  c1: Point;
  c2: Point;
  p2: Point;
  /** Point at t = 0.5, for the label. */
  mid: Point;
  /** Unit tangents pointing into the end points, for arrowheads. */
  startDir: Point;
  endDir: Point;
}

function unit(x: number, y: number): Point {
  const l = Math.hypot(x, y) || 1;
  return { x: x / l, y: y / l };
}

/** Cubic bezier between two anchors leaving each along its side normal. `toSide` may be null for a free end. */
export function edgeGeometry(p1: Point, fromSide: Side, p2: Point, toSide: Side | null): EdgeGeometry {
  const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
  const k = Math.min(Math.max(dist * 0.45, 30), 220);
  const n1 = normal(fromSide);
  const c1 = { x: p1.x + n1.x * k, y: p1.y + n1.y * k };
  let c2: Point;
  if (toSide) {
    const n2 = normal(toSide);
    c2 = { x: p2.x + n2.x * k, y: p2.y + n2.y * k };
  } else c2 = { x: (c1.x + p2.x) / 2, y: (c1.y + p2.y) / 2 };
  const mid = {
    x: 0.125 * p1.x + 0.375 * c1.x + 0.375 * c2.x + 0.125 * p2.x,
    y: 0.125 * p1.y + 0.375 * c1.y + 0.375 * c2.y + 0.125 * p2.y,
  };
  const r = (n: number) => Math.round(n * 10) / 10;
  return {
    d: `M${r(p1.x)},${r(p1.y)} C${r(c1.x)},${r(c1.y)} ${r(c2.x)},${r(c2.y)} ${r(p2.x)},${r(p2.y)}`,
    p1, c1, c2, p2, mid,
    startDir: unit(p1.x - c1.x, p1.y - c1.y),
    endDir: unit(p2.x - c2.x, p2.y - c2.y),
  };
}

/** Triangle points for an arrowhead whose tip is at `tip`, pointing along `dir`. */
export function arrowHead(tip: Point, dir: Point, size = 11): string {
  const bx = tip.x - dir.x * size;
  const by = tip.y - dir.y * size;
  const w = size * 0.5;
  const px = -dir.y * w;
  const py = dir.x * w;
  const f = (n: number) => Math.round(n * 10) / 10;
  return `${f(tip.x)},${f(tip.y)} ${f(bx + px)},${f(by + py)} ${f(bx - px)},${f(by - py)}`;
}

export function containsPoint(r: Rect, p: Point): boolean {
  return p.x >= r.x && p.x <= r.x + r.width && p.y >= r.y && p.y <= r.y + r.height;
}

export function intersects(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

export function containsRect(outer: Rect, inner: Rect): boolean {
  return inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;
}

/** Rect spanning two corner points in any order. */
export function rectFromPoints(a: Point, b: Point): Rect {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
}

export function bounds(rects: Iterable<Rect>): Rect | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const r of rects) {
    x0 = Math.min(x0, r.x);
    y0 = Math.min(y0, r.y);
    x1 = Math.max(x1, r.x + r.width);
    y1 = Math.max(y1, r.y + r.height);
  }
  return x0 === Infinity ? null : { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/**
 * Topmost node under a point. Cards win over groups, because groups sit behind the cards they hold.
 * `nodes` is in z-order (first is lowest).
 */
export function hitTest(nodes: readonly CanvasNode[], p: Point): CanvasNode | null {
  let group: CanvasNode | null = null;
  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i];
    if (!containsPoint(n, p)) continue;
    if (n.type !== 'group') return n;
    group ??= n;
  }
  return group;
}

/** Nodes selected by a marquee: cards it touches, groups it fully encloses. */
export function marqueeSelect(nodes: readonly CanvasNode[], r: Rect): string[] {
  const out: string[] = [];
  for (const n of nodes) if (n.type === 'group' ? containsRect(r, n) : intersects(r, n)) out.push(n.id);
  return out;
}

/** Nodes whose rect lies inside the group, which move with it. */
export function nodesInGroup(nodes: readonly CanvasNode[], group: Rect & { id?: string }): string[] {
  const out: string[] = [];
  for (const n of nodes) if (n.id !== group.id && containsRect(group, n)) out.push(n.id);
  return out;
}

export interface Guide {
  axis: 'x' | 'y';
  /** World coordinate of the guide line. */
  pos: number;
  from: number;
  to: number;
}

export interface SnapResult {
  dx: number;
  dy: number;
  guides: Guide[];
}

/**
 * Offset to apply to `r` so its edges or center line up with another rect (within `threshold`,
 * world units), else with the grid. Object snapping wins over grid snapping per axis.
 */
export function snapRect(r: Rect, others: readonly Rect[], opts: { grid?: number; threshold: number; objects?: boolean }): SnapResult {
  const guides: Guide[] = [];
  const axis = (a: 'x' | 'y'): number | null => {
    const pos = a === 'x' ? r.x : r.y;
    const size = a === 'x' ? r.width : r.height;
    const mine = [pos, pos + size / 2, pos + size];
    let best: { d: number; at: number } | null = null;
    if (opts.objects !== false) {
      for (const o of others) {
        const op = a === 'x' ? o.x : o.y;
        const os = a === 'x' ? o.width : o.height;
        for (const t of [op, op + os / 2, op + os]) {
          for (const m of mine) {
            const d = t - m;
            if (Math.abs(d) <= opts.threshold && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, at: t };
          }
        }
      }
    }
    if (best) {
      // Guide spans every rect touching the snapped line, so the user sees what it aligned to.
      const moved = a === 'x' ? { ...r, x: r.x + best.d } : { ...r, y: r.y + best.d };
      let lo = a === 'x' ? moved.y : moved.x;
      let hi = lo + (a === 'x' ? moved.height : moved.width);
      for (const o of others) {
        const op = a === 'x' ? o.x : o.y;
        const os = a === 'x' ? o.width : o.height;
        if ([op, op + os / 2, op + os].some((t) => Math.abs(t - best!.at) < 0.5)) {
          lo = Math.min(lo, a === 'x' ? o.y : o.x);
          hi = Math.max(hi, (a === 'x' ? o.y + o.height : o.x + o.width));
        }
      }
      guides.push({ axis: a, pos: best.at, from: lo, to: hi });
      return best.d;
    }
    if (opts.grid) return Math.round(pos / opts.grid) * opts.grid - pos;
    return null;
  };
  return { dx: axis('x') ?? 0, dy: axis('y') ?? 0, guides };
}

export function snapValue(v: number, grid: number): number {
  return Math.round(v / grid) * grid;
}

export type AlignMode = 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom';

/** New positions (id -> {x, y}) that align the rects on one line. */
export function align<T extends Rect & { id: string }>(rects: readonly T[], mode: AlignMode): Map<string, Point> {
  const out = new Map<string, Point>();
  const b = bounds(rects);
  if (!b || rects.length < 2) return out;
  for (const r of rects) {
    let { x, y } = r;
    if (mode === 'left') x = b.x;
    else if (mode === 'right') x = b.x + b.width - r.width;
    else if (mode === 'hcenter') x = b.x + b.width / 2 - r.width / 2;
    else if (mode === 'top') y = b.y;
    else if (mode === 'bottom') y = b.y + b.height - r.height;
    else y = b.y + b.height / 2 - r.height / 2;
    out.set(r.id, { x: Math.round(x), y: Math.round(y) });
  }
  return out;
}

/** Equal gaps between rects along one axis; the outermost two stay put. */
export function distribute<T extends Rect & { id: string }>(rects: readonly T[], axis: 'h' | 'v'): Map<string, Point> {
  const out = new Map<string, Point>();
  if (rects.length < 3) return out;
  const pos = (r: Rect) => (axis === 'h' ? r.x : r.y);
  const size = (r: Rect) => (axis === 'h' ? r.width : r.height);
  const sorted = [...rects].sort((a, b) => pos(a) - pos(b));
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  const span = pos(last) + size(last) - pos(first);
  const total = sorted.reduce((s, r) => s + size(r), 0);
  const gap = (span - total) / (sorted.length - 1);
  let at = pos(first);
  for (const r of sorted) {
    out.set(r.id, axis === 'h' ? { x: Math.round(at), y: r.y } : { x: r.x, y: Math.round(at) });
    at += size(r) + gap;
  }
  return out;
}

/** Uniform-grid spatial index over node rects, for viewport culling and hit tests on large canvases. */
export class SpatialIndex {
  private cells = new Map<string, number[]>();
  constructor(private items: readonly Rect[], private cell = 512) {
    items.forEach((r, i) => {
      const x0 = Math.floor(r.x / cell), x1 = Math.floor((r.x + r.width) / cell);
      const y0 = Math.floor(r.y / cell), y1 = Math.floor((r.y + r.height) / cell);
      // Huge rects (big groups) would fill thousands of cells; they go in a shared overflow bucket.
      if ((x1 - x0 + 1) * (y1 - y0 + 1) > 64) {
        this.bucket('big').push(i);
        return;
      }
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) this.bucket(`${x},${y}`).push(i);
    });
  }

  private bucket(k: string): number[] {
    let b = this.cells.get(k);
    if (!b) this.cells.set(k, (b = []));
    return b;
  }

  /** Indices of items intersecting `r`, in ascending (z) order. */
  query(r: Rect): number[] {
    const c = this.cell;
    const seen = new Set<number>();
    const x0 = Math.floor(r.x / c), x1 = Math.floor((r.x + r.width) / c);
    const y0 = Math.floor(r.y / c), y1 = Math.floor((r.y + r.height) / c);
    const visit = (b: number[] | undefined) => {
      if (b) for (const i of b) if (!seen.has(i) && intersects(this.items[i], r)) seen.add(i);
    };
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > this.cells.size) {
      for (const b of this.cells.values()) visit(b);
    } else {
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) visit(this.cells.get(`${x},${y}`));
      visit(this.cells.get('big'));
    }
    return [...seen].sort((a, b) => a - b);
  }
}
