import { DIAMOND_HALF, FLAG_DIAGRAM, FLAG_HIDDEN, FLAG_HIGHLIGHT, FLAG_PINNED, LINK_PALETTE_SLOTS, screenRadius, SQUARE_HALF, type Camera, type DrawOptions, type GraphRenderer, type Rgba } from './types';

const css = (c: Rgba, alphaScale = 1) => `rgba(${Math.round(c[0] * 255)},${Math.round(c[1] * 255)},${Math.round(c[2] * 255)},${c[3] * alphaScale})`;

/**
 * Fallback for machines without WebGL2. Batches one path per color and per link state and culls
 * to the viewport, so even 10,000 nodes stay interactive in software rendering.
 */
export class Canvas2DRenderer implements GraphRenderer {
  readonly kind = 'canvas2d' as const;
  private ctx: CanvasRenderingContext2D;
  private n = 0;
  private links: Uint32Array<ArrayBufferLike> = new Uint32Array(0);
  private linkTypes: Uint8Array | null = null;
  private palette = new Float32Array(LINK_PALETTE_SLOTS * 4);
  /** Palette slots that have links, so a frame builds paths only for those. */
  private usedSlots: number[] = [];
  private pos: Float32Array<ArrayBufferLike> = new Float32Array(0);
  private radii: Float32Array<ArrayBufferLike> = new Float32Array(0);
  private flags: Uint8Array<ArrayBufferLike> = new Uint8Array(0);
  /** Node indices grouped by color, with the CSS color string per group. */
  private groups: { color: string; nodes: Uint32Array }[] = [];
  private pinned: number[] = [];
  private w = 1;
  private h = 1;
  private dpr = 1;

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d', { alpha: true })!;
  }

  resize(w: number, h: number, dpr: number): void {
    this.w = Math.max(1, w);
    this.h = Math.max(1, h);
    this.dpr = dpr;
    this.canvas.width = Math.round(this.w * dpr);
    this.canvas.height = Math.round(this.h * dpr);
  }

  setTopology(n: number, links: Uint32Array, linkTypes?: Uint8Array | null): void {
    this.n = n;
    this.links = links;
    this.linkTypes = linkTypes && linkTypes.length === links.length / 2 ? linkTypes : null;
    const used = new Set<number>();
    if (this.linkTypes) for (const t of this.linkTypes) if (t > 0 && t < LINK_PALETTE_SLOTS) used.add(t);
    this.usedSlots = [...used].sort((a, b) => a - b);
    if (this.flags.length !== n) this.flags = new Uint8Array(n);
  }

  setNodeStyle(radii: Float32Array, colors: Uint8Array, _enterOrder: Float32Array): void {
    this.radii = radii;
    const byColor = new Map<number, number[]>();
    for (let i = 0; i < this.n; i++) {
      const key = ((colors[i * 4] << 24) | (colors[i * 4 + 1] << 16) | (colors[i * 4 + 2] << 8) | colors[i * 4 + 3]) >>> 0;
      let list = byColor.get(key);
      if (!list) byColor.set(key, (list = []));
      list.push(i);
    }
    this.groups = [...byColor].map(([k, nodes]) => ({
      color: `rgba(${k >>> 24},${(k >>> 16) & 255},${(k >>> 8) & 255},${(k & 255) / 255})`,
      nodes: Uint32Array.from(nodes),
    }));
  }

  setPositions(p: Float32Array): void {
    this.pos = p;
  }

  setLinkPalette(colors: Float32Array): void {
    this.palette.set(colors.subarray(0, this.palette.length));
  }

  setHighlightLinks(): void {
    // Highlighted links are found per frame from the hover index.
  }

  setFlags(flags: Uint8Array): void {
    this.flags = flags;
    this.pinned = [];
    for (let i = 0; i < flags.length; i++) if (flags[i] & FLAG_PINNED) this.pinned.push(i);
  }

  render(cam: Camera, o: DrawOptions): void {
    const { ctx, pos, radii, flags, links } = this;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    if (!this.n || pos.length < this.n * 2) return;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    const z = cam.zoom;
    const lin = !!o.linear;
    const ox = this.w / 2 - cam.x * z;
    const oy = this.h / 2 - cam.y * z;
    const W = this.w;
    const H = this.h;
    const t = o.theme;
    const hover = o.hover;
    const dimAlpha = hover >= 0 ? 1 - 0.82 * o.dim : 1;

    // Links: one path for normal links, one per link type and one for highlighted ones.
    if (links.length) {
      ctx.lineWidth = Math.max(0.5, o.lineWidthPx);
      ctx.lineCap = 'round';
      const normal = new Path2D();
      const hi = new Path2D();
      const types = this.linkTypes;
      const pal = this.palette;
      const typed: (Path2D | null)[] = [];
      for (const slot of this.usedSlots) typed[slot] = pal[slot * 4 + 3] > 0 ? new Path2D() : null;
      for (let k = 0; k < links.length; k += 2) {
        const a = links[k];
        const b = links[k + 1];
        if ((flags[a] | flags[b]) & FLAG_HIDDEN) continue;
        if (o.hideLinks && !(hover >= 0 && (a === hover || b === hover))) continue;
        const slot = types ? types[k >> 1] : 0;
        const typedPath = slot > 0 && slot < LINK_PALETTE_SLOTS ? typed[slot] : undefined;
        if (typedPath === null) continue;
        const x1 = pos[a * 2] * z + ox;
        const y1 = pos[a * 2 + 1] * z + oy;
        const x2 = pos[b * 2] * z + ox;
        const y2 = pos[b * 2 + 1] * z + oy;
        if ((x1 < 0 && x2 < 0) || (x1 > W && x2 > W) || (y1 < 0 && y2 < 0) || (y1 > H && y2 > H)) continue;
        const path = hover >= 0 && (a === hover || b === hover) ? hi : (typedPath ?? normal);
        path.moveTo(x1, y1);
        path.lineTo(x2, y2);
        if (o.arrows && z > 0.25) {
          const dx = x2 - x1;
          const dy = y2 - y1;
          const len = Math.hypot(dx, dy);
          const rb = screenRadius(radii[b], z, lin);
          const L = Math.min(10, Math.max(4, 7 * Math.sqrt(z)));
          if (len > rb + L * 2) {
            const ux = dx / len;
            const uy = dy / len;
            const tx = x2 - ux * rb;
            const ty = y2 - uy * rb;
            path.moveTo(tx - ux * L - uy * L * 0.5, ty - uy * L + ux * L * 0.5);
            path.lineTo(tx, ty);
            path.lineTo(tx - ux * L + uy * L * 0.5, ty - uy * L - ux * L * 0.5);
          }
        }
      }
      const fade = hover >= 0 ? 1 - 0.85 * o.dim : 1;
      ctx.strokeStyle = css(t.line, o.linkAlpha * fade);
      ctx.stroke(normal);
      const typedAlpha = Math.min(1, Math.max(t.line[3] * o.linkAlpha * 1.7, 0.32)) * fade;
      for (const slot of this.usedSlots) {
        const p = typed[slot];
        if (!p) continue;
        ctx.strokeStyle = css([pal[slot * 4], pal[slot * 4 + 1], pal[slot * 4 + 2], typedAlpha]);
        ctx.stroke(p);
      }
      if (hover >= 0) {
        ctx.strokeStyle = css(t.lineHighlight);
        ctx.stroke(hi);
      }
    }

    // Nodes: dimmed ones first, then normal ones, one fill per color group. While a node is
    // hovered, everything except it and its neighbors is dimmed.
    const square = !!o.square;
    const hollow = !!o.ring;
    const selectedSolid = !!o.accentSelected && o.selected >= 0;
    const cr = t.nodeRadius;
    const box = (x: number, y: number, h: number) => {
      if (cr > 0) ctx.roundRect(x - h, y - h, h * 2, h * 2, Math.min(cr, h * 0.6));
      else ctx.rect(x - h, y - h, h * 2, h * 2);
    };
    const diamond = (x: number, y: number, h: number) => {
      ctx.moveTo(x + h, y);
      ctx.lineTo(x, y + h);
      ctx.lineTo(x - h, y);
      ctx.lineTo(x, y - h);
      ctx.closePath();
    };
    const dimmed = (i: number) => hover >= 0 && i !== hover && !(flags[i] & FLAG_HIGHLIGHT);
    for (const pass of [true, false]) {
      if (pass && hover < 0) continue;
      ctx.globalAlpha = pass ? dimAlpha : 1;
      for (const g of this.groups) {
        ctx.beginPath();
        let any = false;
        for (let k = 0; k < g.nodes.length; k++) {
          const i = g.nodes[k];
          const f = flags[i];
          if (f & FLAG_HIDDEN || dimmed(i) !== pass || (selectedSolid && i === o.selected)) continue;
          const x = pos[i * 2] * z + ox;
          const y = pos[i * 2 + 1] * z + oy;
          const r = screenRadius(radii[i], z, lin);
          const extent = f & FLAG_DIAGRAM ? r * DIAMOND_HALF : r;
          if (x + extent < 0 || x - extent > W || y + extent < 0 || y - extent > H) continue;
          if (f & FLAG_DIAGRAM) {
            diamond(x, y, extent);
          } else if (square) {
            box(x, y, r * SQUARE_HALF);
          } else {
            ctx.moveTo(x + r, y);
            ctx.arc(x, y, r, 0, Math.PI * 2);
          }
          any = true;
        }
        if (any) {
          if (hollow) {
            ctx.fillStyle = css(t.bg);
            ctx.fill();
            ctx.lineWidth = 1.5;
            ctx.strokeStyle = g.color;
            ctx.stroke();
          } else {
            ctx.fillStyle = g.color;
            ctx.fill();
          }
        }
      }
    }
    ctx.globalAlpha = 1;
    if (selectedSolid) {
      const i = o.selected;
      if (i < this.n && !(flags[i] & FLAG_HIDDEN)) {
        const x = pos[i * 2] * z + ox;
        const y = pos[i * 2 + 1] * z + oy;
        const r = screenRadius(radii[i], z, lin) * (hollow ? 1.2 : 1);
        ctx.beginPath();
        if (flags[i] & FLAG_DIAGRAM) diamond(x, y, r * DIAMOND_HALF);
        else box(x, y, r * SQUARE_HALF);
        ctx.fillStyle = css(t.accent);
        ctx.fill();
      }
    }

    const ring = (i: number, width: number, color: string) => {
      if (i < 0 || i >= this.n || flags[i] & FLAG_HIDDEN) return;
      const x = pos[i * 2] * z + ox;
      const y = pos[i * 2 + 1] * z + oy;
      const r = screenRadius(radii[i], z, lin);
      ctx.beginPath();
      if (flags[i] & FLAG_DIAGRAM) diamond(x, y, (r + 1.25 + width / 2) * DIAMOND_HALF);
      else if (square) {
        const h = r * SQUARE_HALF + 1.25 + width / 2;
        ctx.rect(x - h, y - h, h * 2, h * 2);
      } else ctx.arc(x, y, r + 1.25 + width / 2, 0, Math.PI * 2);
      ctx.lineWidth = width;
      ctx.strokeStyle = color;
      ctx.stroke();
    };
    if (this.pinned.length) {
      const pinColor = css([t.text[0], t.text[1], t.text[2], 0.45]);
      for (const i of this.pinned) if (i !== hover && i !== o.selected) ring(i, 1.5, pinColor);
    }
    if (o.selected !== hover && !(hollow && selectedSolid)) ring(o.selected, 2.4, css(t.accent));
    ring(hover, 3, css(t.accent, Math.max(o.dim, 0.35)));
  }

  dispose(): void {
    this.groups = [];
  }
}
