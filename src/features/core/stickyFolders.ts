/**
 * Sticky folder stack for the file explorer, after VS Code's sticky scroll. All functions work on
 * the flat row model, so the cost per scroll event is O(depth) and independent of the row count.
 */

export const MAX_STICKY = 7;

export interface StickyModel {
  /** Nesting depth of each row. */
  depth: ArrayLike<number>;
  /** Index of each row's parent folder, or -1 at the root. */
  parent: Int32Array;
  /** Index of the last row inside each row's subtree (the row itself when it has no children). */
  end: Int32Array;
}

export interface StickyItem {
  /** Row index of the pinned folder. */
  index: number;
  /** Offset in px from the top of the viewport, negative while the row is being pushed out. */
  top: number;
}

/** One pass over the rows in tree order. */
export function buildStickyModel(depths: ArrayLike<number>): StickyModel {
  const n = depths.length;
  const parent = new Int32Array(n);
  const end = new Int32Array(n);
  const open: number[] = [];
  for (let i = 0; i < n; i++) {
    while (open.length && depths[open[open.length - 1]] >= depths[i]) end[open.pop()!] = i - 1;
    parent[i] = open.length ? open[open.length - 1] : -1;
    open.push(i);
  }
  while (open.length) end[open.pop()!] = n - 1;
  return { depth: depths, parent, end };
}

/**
 * Rows to pin for a list scrolled to `scrollTop`. Level k of the stack is the ancestor at depth k
 * of the row that would sit in slot k, which is how VS Code builds its stack. A folder whose last
 * child is leaving the viewport slides up by the overlap, so the next row pushes it out.
 * With more than `max` levels the innermost ones are kept.
 */
export function computeStickyStack(m: StickyModel, scrollTop: number, rowHeight: number, padding: number, max = MAX_STICKY): StickyItem[] {
  const n = m.depth.length;
  const y = scrollTop - padding;
  if (n === 0 || y <= 0 || max <= 0) return [];
  const chain: number[] = [];
  for (let k = 0; k < 256; k++) {
    let p = Math.min(n - 1, Math.floor((y + k * rowHeight) / rowHeight));
    // Past the end of the folder above, that folder is sliding out; its last row stands in for p so
    // the levels beneath slide with it instead of vanishing.
    if (k > 0) p = Math.min(p, m.end[chain[k - 1]]);
    if (m.depth[p] <= k) break;
    let a = p;
    while (m.depth[a] > k) a = m.parent[a];
    chain.push(a);
  }
  const shown = chain.length > max ? chain.slice(chain.length - max) : chain;
  // From the innermost row outwards: a row sits in its slot unless its subtree ends above the slot
  // bottom, and it never overlaps the row below it.
  const out: StickyItem[] = [];
  let below = Infinity;
  for (let j = shown.length - 1; j >= 0; j--) {
    const a = shown[j];
    const subtreeBottom = padding + (m.end[a] + 1) * rowHeight - scrollTop;
    const top = Math.min(j * rowHeight, subtreeBottom - rowHeight, below - rowHeight);
    below = top;
    if (top > -rowHeight) out.push({ index: a, top });
  }
  return out.reverse();
}
