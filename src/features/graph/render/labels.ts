import { FLAG_HIDDEN, FLAG_HIGHLIGHT, SQUARE_HALF, screenRadius, type Camera, type GraphTheme } from './types';

const MAX_LABELS = 320;
/** Occupancy grid cell, CSS px. Labels reserve every cell their box touches. */
const CELL = 6;
const ALPHA_STEPS = 16;
/** Widths are measured once at this size and scaled, so zooming never re-measures. */
const REF_SIZE = 12;
/** Candidates examined per frame; bounds the frame cost when thousands of labels compete. */
const MAX_CANDIDATES = 2500;
/** Nodes ranked below this by degree get a lower label threshold. */
const HUB_RANKS = 24;
/** Labels fainter than this are skipped: text at low opacity reads as a smudge. */
const MIN_ALPHA = 0.5;
/** Smallest tile side, CSS px, that holds a label. */
const MIN_TILE_PX = 58;
/** Most node boxes reserved per frame; beyond this the nodes are too small to matter. */
const MAX_NODE_BOXES = 6000;

export interface LabelInput {
  labels: string[];
  /** Node indices sorted by importance (degree, descending). */
  order: Uint32Array;
  positions: Float32Array;
  radii: Float32Array;
  flags: Uint8Array;
  hover: number;
  /** 0..1 progress of the hover dimming. */
  dim: number;
  /** Neighbor count of the hovered node; many neighbors get a weaker label boost. */
  neighbors: number;
  /** Selected node, always labeled when on screen; -1 for none. */
  selected: number;
  /** User text fade threshold, -3 (labels early) to 3 (labels late). */
  textFade: number;
  /** Entrance animation progress, 0..1; labels wait for it. */
  enter: number;
  /** Node radius follows zoom linearly (mosaic). */
  linear?: boolean;
  /** Label tiles that are large enough to hold their name, plus the hovered and selected ones (mosaic). */
  namedOnly?: boolean;
  /** Where the selected tile's label goes when the tile is too small to hold it: bottom center, screen px. */
  selectedAt?: { x: number; y: number };
  /** Screen boxes that labels keep clear of. */
  reserved?: { x0: number; y0: number; x1: number; y1: number }[];
  /** Draws beneath the labels, on the cleared canvas in CSS pixels. */
  underlay?: (ctx: CanvasRenderingContext2D) => void;
}

/**
 * Labels on a 2D overlay canvas. A label's opacity follows its node's zoomed size, so hubs get
 * labels first as you zoom in; labels are placed in importance order and skipped when they would
 * overlap one already placed, tested against a byte grid of the screen. At most MAX_LABELS are
 * drawn per frame, and nothing is allocated per frame once fill styles and widths are cached.
 */
export class LabelLayer {
  private ctx: CanvasRenderingContext2D;
  private w = 1;
  private h = 1;
  private dpr = 1;
  private widthCache = new Map<string, number>();
  private grid = new Uint8Array(0);
  private cols = 0;
  private rows = 0;
  private styleKey = '';
  private fills: string[] = [];
  private halos: string[] = [];
  /** Labels drawn last frame, for tests and stats. */
  drawn = 0;

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
  }

  resize(w: number, h: number, dpr: number): void {
    this.w = Math.max(1, w);
    this.h = Math.max(1, h);
    this.dpr = dpr;
    this.canvas.width = Math.round(this.w * dpr);
    this.canvas.height = Math.round(this.h * dpr);
    this.cols = Math.ceil(this.w / CELL) + 1;
    this.rows = Math.ceil(this.h / CELL) + 1;
    this.grid = new Uint8Array(this.cols * this.rows);
  }

  private refFont = '';

  /** Width at REF_SIZE; the caller scales it to the current size. */
  private measure(text: string): number {
    let w = this.widthCache.get(text);
    if (w === undefined) {
      const font = this.ctx.font;
      this.ctx.font = this.refFont;
      w = this.ctx.measureText(text).width;
      this.ctx.font = font;
      if (this.widthCache.size > 30000) this.widthCache.clear();
      this.widthCache.set(text, w);
    }
    return w;
  }

  /** True when the cell under (x, y) is free; a cheap test before measuring. */
  private freeAt(x: number, y: number): boolean {
    const c = Math.floor(x / CELL);
    const r = Math.floor(y / CELL);
    if (c < 0 || r < 0 || c >= this.cols || r >= this.rows) return true;
    return !this.grid[r * this.cols + c];
  }

  private styles(theme: GraphTheme): void {
    const [tr, tg, tb] = theme.text.map((c) => Math.round(c * 255));
    const [br, bg, bb] = theme.bg.map((c) => Math.round(c * 255));
    const key = `${tr},${tg},${tb}|${br},${bg},${bb}`;
    if (key === this.styleKey) return;
    this.styleKey = key;
    this.fills = [];
    this.halos = [];
    for (let k = 0; k <= ALPHA_STEPS; k++) {
      const a = k / ALPHA_STEPS;
      this.fills.push(`rgba(${tr},${tg},${tb},${a.toFixed(3)})`);
      this.halos.push(`rgba(${br},${bg},${bb},${(0.95 * a).toFixed(3)})`);
    }
  }

  /** True when the box is free; marks it taken. */
  private claim(x0: number, y0: number, x1: number, y1: number, force: boolean): boolean {
    const c0 = Math.max(0, Math.floor(x0 / CELL));
    const c1 = Math.min(this.cols - 1, Math.floor(x1 / CELL));
    const r0 = Math.max(0, Math.floor(y0 / CELL));
    const r1 = Math.min(this.rows - 1, Math.floor(y1 / CELL));
    const g = this.grid;
    const cols = this.cols;
    if (!force) {
      for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) if (g[r * cols + c]) return false;
    }
    for (let r = r0; r <= r1; r++) g.fill(1, r * cols + c0, r * cols + c1 + 1);
    return true;
  }


  /** The text cut to `maxW` CSS px at the current font, with an ellipsis; null when fewer than 3 characters fit. */
  private fit(text: string, maxW: number, scale: number): string | null {
    if (this.measure(text) * scale <= maxW) return text;
    let lo = 0;
    let hi = text.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.measure(text.slice(0, mid) + '…') * scale <= maxW) lo = mid;
      else hi = mid - 1;
    }
    return lo >= 3 ? text.slice(0, lo).trimEnd() + '…' : null;
  }

  /** One or two lines that fit `maxW`, breaking at a space; null when even a cut first line is too short. */
  private wrap(text: string, maxW: number, scale: number): string[] | null {
    if (this.measure(text) * scale <= maxW) return [text];
    const words = text.split(' ');
    for (let cut = words.length - 1; cut >= 1; cut--) {
      const first = words.slice(0, cut).join(' ');
      if (this.measure(first) * scale > maxW) continue;
      const rest = this.fit(words.slice(cut).join(' '), maxW, scale);
      return rest ? [first, rest] : null;
    }
    const one = this.fit(text, maxW, scale);
    return one ? [one] : null;
  }

  /** Mosaic: names inside tiles that are large enough, and pills for the hovered and selected tiles. */
  private tileLabels(cam: Camera, input: LabelInput, theme: GraphTheme, size: number, enterAlpha: number): void {
    const { ctx, w: W, h: H } = this;
    const { positions: pos, radii, flags, labels, hover, selected } = input;
    const z = cam.zoom;
    const ox = W / 2 - cam.x * z;
    const oy = H / 2 - cam.y * z;
    const scale = size / REF_SIZE;
    const inside = new Set<number>();
    ctx.textBaseline = 'middle';
    for (let i = 0; i < labels.length && this.drawn < MAX_LABELS; i++) {
      if (flags[i] & FLAG_HIDDEN) continue;
      const side = screenRadius(radii[i], z, true) * SQUARE_HALF * 2;
      if (side < MIN_TILE_PX) continue;
      const x = pos[i * 2] * z + ox;
      const y = pos[i * 2 + 1] * z + oy;
      if (x + side / 2 < 0 || x - side / 2 > W || y + side / 2 < 0 || y - side / 2 > H) continue;
      const lines = this.wrap(labels[i], side - 10, scale);
      if (!lines) continue;
      const k = Math.round(enterAlpha * ALPHA_STEPS);
      ctx.strokeStyle = this.halos[k];
      ctx.fillStyle = this.fills[k];
      const lh = size + 1;
      let widest = 0;
      for (const line of lines) widest = Math.max(widest, this.measure(line) * scale);
      // A label never straddles the canvas edge or the corner controls.
      if (x - widest / 2 < 4 || x + widest / 2 > W - 4 || y < 24 || y > H - 30) continue;
      for (let l = 0; l < lines.length; l++) {
        const ly = y + (l - (lines.length - 1) / 2) * lh;
        ctx.strokeText(lines[l], x, ly);
        ctx.fillText(lines[l], x, ly);
      }
      inside.add(i);
      this.drawn++;
    }
    ctx.textBaseline = 'top';
    const pill = (i: number, atX: number, top: number, anchored = false) => {
      let text = labels[i];
      if (text.length > 48) text = text.slice(0, 46) + '…';
      const w = this.measure(text) * scale;
      // A pill whose anchor scrolled out of view is dropped; clamping it would pin it over the corner controls.
      if (anchored && (atX < 0 || atX > W || top < 24 || top > H - 34)) return;
      const x = Math.min(Math.max(atX, w / 2 + 6), W - w / 2 - 6);
      const y = Math.min(Math.max(top, 4), H - size - 10);
      const [br, bg, bb] = theme.bg.map((c) => Math.round(c * 255));
      ctx.fillStyle = `rgba(${br},${bg},${bb},0.94)`;
      ctx.beginPath();
      ctx.roundRect(x - w / 2 - 5, y - 2, w + 10, size + 6, 4);
      ctx.fill();
      ctx.fillStyle = this.fills[ALPHA_STEPS];
      ctx.fillText(text, x, y + 1);
      this.drawn++;
    };
    const below = (i: number) => {
      const r = screenRadius(radii[i], z, true) * SQUARE_HALF;
      pill(i, pos[i * 2] * z + ox, pos[i * 2 + 1] * z + oy + r + 4);
    };
    if (selected >= 0 && selected < labels.length && !inside.has(selected) && !(flags[selected] & FLAG_HIDDEN) && selected !== hover) {
      if (input.selectedAt) pill(selected, input.selectedAt.x, input.selectedAt.y, true);
      else below(selected);
    }
    if (hover >= 0 && hover < labels.length && !inside.has(hover)) below(hover);
  }

  render(cam: Camera, input: LabelInput, theme: GraphTheme): number {
    const { ctx, w: W, h: H } = this;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    const { positions: pos, radii, flags, labels, order, hover, selected } = input;
    const n = labels.length;
    this.drawn = 0;
    if (!n || pos.length < n * 2 || input.enter < 0.6) return 0;
    const enterAlpha = Math.min(1, (input.enter - 0.6) / 0.4);
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.grid.fill(0);
    input.underlay?.(ctx);
    if (input.reserved) for (const b of input.reserved) this.claim(b.x0, b.y0, b.x1, b.y1, true);
    this.styles(theme);
    const z = cam.zoom;
    const ox = W / 2 - cam.x * z;
    const oy = H / 2 - cam.y * z;
    const size = Math.round(Math.min(14, Math.max(11, 11 + Math.log2(Math.max(z, 0.5)) * 1.5)));
    const font = `500 ${size}px ${theme.labelFont}`;
    const refFont = `500 ${REF_SIZE}px ${theme.labelFont}`;
    if (refFont !== this.refFont) {
      this.refFont = refFont;
      this.widthCache.clear();
    }
    ctx.font = font;
    const scale = size / REF_SIZE;
    let candidates = 0;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 4.5;
    // Importance is the node's uncapped zoomed size: big nodes and close zoom both raise it.
    const threshold = theme.labelThreshold * Math.pow(2, input.textFade * 0.5);
    const hovering = hover >= 0 && input.dim > 0.02;
    const boost = Math.max(0.3, Math.min(1, Math.sqrt(40 / Math.max(1, input.neighbors))));

    // The most connected nodes label at about half the zoomed size of the rest, so a fitted graph
    // still names its hubs.
    const avoidNodes = !input.namedOnly;
    if (avoidNodes) {
      // Labels keep clear of other nodes, not just other labels.
      let boxes = 0;
      for (let i = 0; i < n && boxes < MAX_NODE_BOXES; i++) {
        if (flags[i] & FLAG_HIDDEN) continue;
        const x = pos[i * 2] * z + ox;
        const y = pos[i * 2 + 1] * z + oy;
        const r = screenRadius(radii[i], z, input.linear) + 1;
        if (x + r < 0 || x - r > W || y + r < 0 || y - r > H) continue;
        this.claim(x - r, y - r, x + r, y + r, true);
        boxes++;
      }
    }

    const draw = (i: number, forced: boolean, rank: number): void => {
      const f = flags[i];
      if (f & FLAG_HIDDEN) return;
      let alpha: number;
      if (forced) alpha = 1;
      else {
        const thr = threshold * (0.45 + 0.55 * Math.min(1, rank / HUB_RANKS));
        const t = Math.min(1, Math.max(0, (radii[i] * z - thr) / (thr * 0.6)));
        alpha = t * t * (3 - 2 * t);
        if (hovering) alpha = f & FLAG_HIGHLIGHT ? Math.max(alpha, input.dim * boost) : alpha * (1 - 0.8 * input.dim);
      }
      alpha *= enterAlpha;
      if (alpha < (forced ? 0.04 : MIN_ALPHA)) return;
      const x = pos[i * 2] * z + ox;
      const r = screenRadius(radii[i], z, input.linear);
      const y = pos[i * 2 + 1] * z + oy + r + (avoidNodes ? CELL : 4);
      if (x < -300 || x > W + 300 || y < -20 || y > H + 4) return;
      if (!forced) {
        if (++candidates > MAX_CANDIDATES) return;
        if (!this.freeAt(x, y + size / 2)) return;
      }
      let text = labels[i];
      if (text.length > 48) text = text.slice(0, 46) + '…';
      const tw = this.measure(text) * scale;
      const x0 = x - tw / 2 - 2;
      const x1 = x + tw / 2 + 2;
      if (x1 < 0 || x0 > W) return;
      if (!this.claim(x0, y, x1, y + size + 1, forced)) return;
      const k = Math.round(alpha * ALPHA_STEPS);
      ctx.strokeStyle = this.halos[k];
      ctx.strokeText(text, x, y);
      ctx.fillStyle = this.fills[k];
      ctx.fillText(text, x, y);
      this.drawn++;
    };

    if (input.namedOnly) {
      this.tileLabels(cam, input, theme, size, enterAlpha);
      return this.drawn;
    }
    if (hover >= 0 && hover < n) draw(hover, true, 0);
    if (selected >= 0 && selected < n && selected !== hover) draw(selected, true, 0);
    // Hovered neighbors come first among the rest, so they win the overlap contest.
    if (hovering) {
      for (let k = 0; k < order.length && this.drawn < MAX_LABELS; k++) {
        const i = order[k];
        if (i !== hover && i !== selected && flags[i] & FLAG_HIGHLIGHT) draw(i, false, k);
      }
    }
    for (let k = 0; k < order.length && this.drawn < MAX_LABELS; k++) {
      const i = order[k];
      if (i === hover || i === selected || (hovering && flags[i] & FLAG_HIGHLIGHT)) continue;
      draw(i, false, k);
    }
    return this.drawn;
  }
}
