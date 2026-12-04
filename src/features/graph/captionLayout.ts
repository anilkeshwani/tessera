export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** A caption's anchor in screen px: `dx, dy` is the unit direction in which it steps away from its cluster. */
export interface CaptionAnchor {
  text: string;
  x: number;
  y: number;
  dx: number;
  dy: number;
  /** Text size in px. */
  w: number;
  h: number;
  /** Text hangs below the anchor, centered (mosaic), instead of stepping away from it. */
  below: boolean;
}

export interface PlacedCaption {
  text: string;
  align: 'left' | 'right' | 'center';
  /** Draw position: x per `align`, y the vertical center (or the top when `below`). */
  x: number;
  y: number;
  box: Box;
}

const DISTANCES = [10, 22, 38];
const ROTATIONS = [0, 0.5, -0.5, 1, -1, 1.6, -1.6];
const PAD = 4;

function overlap(a: Box, b: Box, pad: number): number {
  const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) + pad;
  const h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) + pad;
  return w > 0 && h > 0 ? w * h : 0;
}

/**
 * Places captions inside the canvas with `margin` to spare, in the given order, so no caption
 * overlaps one placed before it. Each tries a few distances and angles around its anchor and takes
 * the first free spot, else the one with the least overlap. Anchors well outside the canvas drop out.
 */
export function placeCaptions(anchors: readonly CaptionAnchor[], width: number, height: number, margin = 10): PlacedCaption[] {
  const out: PlacedCaption[] = [];
  for (const a of anchors) {
    if (a.x < -60 || a.x > width + 60 || a.y < -30 || a.y > height + 30) continue;
    const candidates: { x: number; y: number; dx: number }[] = [];
    if (a.below) candidates.push({ x: a.x, y: a.y, dx: 0 });
    else {
      for (const dist of DISTANCES) {
        for (const rot of ROTATIONS) {
          const c = Math.cos(rot);
          const s = Math.sin(rot);
          const dx = a.dx * c - a.dy * s;
          const dy = a.dx * s + a.dy * c;
          candidates.push({ x: a.x + dx * dist, y: a.y + dy * dist, dx });
        }
      }
    }
    let best: PlacedCaption | null = null;
    let bestCost = Infinity;
    for (const c of candidates) {
      const align = c.dx > 0.35 ? 'left' : c.dx < -0.35 ? 'right' : 'center';
      const left = align === 'left' ? c.x : align === 'right' ? c.x - a.w : c.x - a.w / 2;
      const top = a.below ? c.y : c.y - a.h / 2;
      const x0 = Math.min(Math.max(left, margin), Math.max(margin, width - margin - a.w));
      const y0 = Math.min(Math.max(top, margin), Math.max(margin, height - margin - a.h));
      const box = { x0, y0, x1: x0 + a.w, y1: y0 + a.h };
      let cost = 0;
      for (const p of out) cost += overlap(box, p.box, PAD);
      if (cost < bestCost) {
        bestCost = cost;
        best = {
          text: a.text,
          align,
          x: align === 'left' ? x0 : align === 'right' ? x0 + a.w : x0 + a.w / 2,
          y: a.below ? y0 : y0 + a.h / 2,
          box,
        };
        if (!cost) break;
      }
    }
    if (best) out.push(best);
  }
  return out;
}
