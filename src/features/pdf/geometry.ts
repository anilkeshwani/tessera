import { itemAt, mergeLineRects, type PageText } from './anchor';
import type { Rect } from './sidecar';

/** A text item with the geometry PDF.js reports: `transform` places the baseline start in PDF space. */
export interface GeoItem {
  str: string;
  transform: number[];
  width: number;
  height: number;
}

/**
 * Rectangles covering `[start, end)` of a page's text, from text item geometry alone, so it works
 * for pages that are not on screen (find results, annotations placed again by quote). Characters
 * are assumed equally wide within an item; good enough to mark a passage.
 */
export function rectsForRange(items: readonly GeoItem[], pt: PageText, start: number, end: number): Rect[] {
  const out: Rect[] = [];
  if (end <= start || !items.length) return out;
  for (let i = Math.max(0, itemAt(pt.starts, start)); i < items.length && pt.starts[i] < end; i++) {
    const it = items[i];
    const len = it.str.length;
    if (!len) continue;
    const s0 = pt.starts[i];
    const a = Math.max(0, start - s0);
    const b = Math.min(len, end - s0);
    if (b <= a) continue;
    const [sa, sb, sc, sd, tx, ty] = it.transform;
    const size = Math.hypot(sc, sd) || it.height || Math.hypot(sa, sb);
    // Only horizontal text gets exact boxes; rotated text gets its item's bounding box.
    if (Math.abs(sb) > 1e-3 || Math.abs(sc) > 1e-3) {
      const w = it.width;
      const corners = [
        [tx, ty],
        [tx + (w * sa) / (Math.hypot(sa, sb) || 1), ty + (w * sb) / (Math.hypot(sa, sb) || 1)],
      ];
      const xs = corners.map((c) => c[0]);
      const ys = corners.map((c) => c[1]);
      out.push([Math.min(...xs) - size * 0.2, Math.min(...ys) - size * 0.2, Math.max(...xs) + size * 0.2, Math.max(...ys) + size]);
      continue;
    }
    const x1 = tx + (it.width * a) / len;
    const x2 = tx + (it.width * b) / len;
    // Baseline to roughly the cap height above and the descender below.
    out.push([Math.min(x1, x2), ty - size * 0.22, Math.max(x1, x2), ty + size * 0.85]);
  }
  return mergeLineRects(out);
}

export function rectContains(r: Rect, x: number, y: number, pad = 0): boolean {
  return x >= r[0] - pad && x <= r[2] + pad && y >= r[1] - pad && y <= r[3] + pad;
}

export function unionRect(rects: readonly Rect[]): Rect | null {
  if (!rects.length) return null;
  return [Math.min(...rects.map((r) => r[0])), Math.min(...rects.map((r) => r[1])), Math.max(...rects.map((r) => r[2])), Math.max(...rects.map((r) => r[3]))];
}
