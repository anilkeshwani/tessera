import { FLAG_DIM, FLAG_HIDDEN, MIN_RADIUS_PX, type Camera, type GraphTheme } from './types';

const MAX_LABELS = 450;
const CELL = 48;

export interface LabelInput {
  labels: string[];
  /** Node indices sorted by importance (degree, descending). */
  order: Uint32Array;
  positions: Float32Array;
  radii: Float32Array;
  flags: Uint8Array;
  hover: number;
  /** Neighbors of the hovered node, always labeled. */
  emphasized: ReadonlySet<number>;
  /** User text fade threshold, -3 (labels early) to 3 (labels late). */
  textFade: number;
}

/**
 * Labels on a 2D overlay canvas. Opacity follows each node's on-screen radius, so hubs get
 * labels first as you zoom in; overlapping labels are culled with a coarse occupancy grid.
 */
export class LabelLayer {
  private ctx: CanvasRenderingContext2D;
  private w = 1;
  private h = 1;
  private dpr = 1;
  private widthCache = new Map<string, number>();
  private font = '';

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
  }

  resize(w: number, h: number, dpr: number): void {
    this.w = Math.max(1, w);
    this.h = Math.max(1, h);
    this.dpr = dpr;
    this.canvas.width = Math.round(this.w * dpr);
    this.canvas.height = Math.round(this.h * dpr);
  }

  private measure(text: string): number {
    let w = this.widthCache.get(text);
    if (w === undefined) {
      w = this.ctx.measureText(text).width;
      if (this.widthCache.size > 20000) this.widthCache.clear();
      this.widthCache.set(text, w);
    }
    return w;
  }

  render(cam: Camera, input: LabelInput, theme: GraphTheme): number {
    const { ctx, w: W, h: H } = this;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    const { positions: pos, radii, flags, labels, order, hover, emphasized } = input;
    const n = labels.length;
    if (!n || pos.length < n * 2) return 0;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    const z = cam.zoom;
    const ox = W / 2 - cam.x * z;
    const oy = H / 2 - cam.y * z;
    const size = Math.round(Math.min(14, Math.max(11, 11 + Math.log2(Math.max(z, 0.5)) * 1.5)));
    const font = `500 ${size}px ${theme.font}`;
    if (font !== this.font) {
      this.font = font;
      this.widthCache.clear();
    }
    ctx.font = font;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 3;
    const [tr, tg, tb] = theme.text.map((c) => Math.round(c * 255));
    const [br, bg, bb] = theme.bg.map((c) => Math.round(c * 255));
    const threshold = 4.2 * Math.pow(2, input.textFade * 0.5);
    const cols = Math.ceil(W / CELL) + 1;
    const grid = new Map<number, number[]>();
    const boxes: number[] = [];

    const fits = (x0: number, y0: number, x1: number, y1: number): boolean => {
      const c0 = Math.max(0, Math.floor(x0 / CELL));
      const c1 = Math.floor(x1 / CELL);
      const r0 = Math.max(0, Math.floor(y0 / CELL));
      const r1 = Math.floor(y1 / CELL);
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const list = grid.get(r * cols + c);
          if (!list) continue;
          for (const b of list) {
            if (x0 < boxes[b + 2] && x1 > boxes[b] && y0 < boxes[b + 3] && y1 > boxes[b + 1]) return false;
          }
        }
      }
      return true;
    };
    const occupy = (x0: number, y0: number, x1: number, y1: number) => {
      const b = boxes.length;
      boxes.push(x0, y0, x1, y1);
      for (let r = Math.max(0, Math.floor(y0 / CELL)); r <= Math.floor(y1 / CELL); r++) {
        for (let c = Math.max(0, Math.floor(x0 / CELL)); c <= Math.floor(x1 / CELL); c++) {
          const key = r * cols + c;
          const list = grid.get(key);
          if (list) list.push(b);
          else grid.set(key, [b]);
        }
      }
    };

    let drawn = 0;
    const draw = (i: number, forced: boolean): void => {
      const f = flags[i];
      if (f & FLAG_HIDDEN) return;
      const r = Math.max(radii[i] * z, MIN_RADIUS_PX);
      let alpha: number;
      if (forced) alpha = 1;
      else {
        // Smoothstep from threshold to 1.6x threshold of the on-screen radius.
        const t = Math.min(1, Math.max(0, (r - threshold) / (threshold * 0.6)));
        alpha = t * t * (3 - 2 * t);
        if (f & FLAG_DIM) alpha *= 0.2;
      }
      if (alpha < 0.04) return;
      const x = pos[i * 2] * z + ox;
      const y = pos[i * 2 + 1] * z + oy + r + 4;
      if (x < -200 || x > W + 200 || y < -20 || y > H + 20) return;
      let text = labels[i];
      if (text.length > 48) text = text.slice(0, 46) + '…';
      const tw = this.measure(text);
      const x0 = x - tw / 2 - 2;
      const x1 = x + tw / 2 + 2;
      const y1 = y + size + 2;
      if (x1 < 0 || x0 > W) return;
      if (i !== hover && !fits(x0, y, x1, y1)) return;
      occupy(x0, y, x1, y1);
      ctx.strokeStyle = `rgba(${br},${bg},${bb},${0.85 * alpha})`;
      ctx.strokeText(text, x, y);
      ctx.fillStyle = `rgba(${tr},${tg},${tb},${alpha})`;
      ctx.fillText(text, x, y);
      drawn++;
    };

    if (hover >= 0 && hover < n) {
      draw(hover, true);
      for (const i of emphasized) if (i !== hover) draw(i, true);
    }
    for (let k = 0; k < order.length && drawn < MAX_LABELS; k++) {
      const i = order[k];
      if (i === hover || emphasized.has(i)) continue;
      draw(i, false);
    }
    return drawn;
  }
}
