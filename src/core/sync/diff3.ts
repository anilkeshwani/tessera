/**
 * Line diff (Myers) and a three-way line merge. Pure and synchronous.
 * Lines keep their terminators, so joining the output reproduces the input bytes exactly.
 */

export function splitLines(text: string): string[] {
  if (!text) return [];
  return text.split(/(?<=\n)/);
}

/** A replaced range: base lines [aStart, aEnd) became other lines [bStart, bEnd). */
export interface Hunk {
  aStart: number;
  aEnd: number;
  bStart: number;
  bEnd: number;
}

/** Beyond this edit distance the middle is reported as one replacement instead of a minimal diff. */
const MAX_EDIT_DISTANCE = 4000;

function intern(a: string[], b: string[]): [Int32Array, Int32Array] {
  const ids = new Map<string, number>();
  const map = (xs: string[]) => {
    const out = new Int32Array(xs.length);
    for (let i = 0; i < xs.length; i++) {
      let id = ids.get(xs[i]);
      if (id === undefined) ids.set(xs[i], (id = ids.size));
      out[i] = id;
    }
    return out;
  };
  return [map(a), map(b)];
}

/** Myers O(ND) diff between two line arrays. Returns hunks in order. */
export function diffLines(a: string[], b: string[]): Hunk[] {
  const [A, B] = intern(a, b);
  let start = 0;
  while (start < A.length && start < B.length && A[start] === B[start]) start++;
  let endA = A.length;
  let endB = B.length;
  while (endA > start && endB > start && A[endA - 1] === B[endB - 1]) {
    endA--;
    endB--;
  }
  const n = endA - start;
  const m = endB - start;
  if (n === 0 && m === 0) return [];
  if (n === 0 || m === 0) return [{ aStart: start, aEnd: endA, bStart: start, bEnd: endB }];

  const max = n + m;
  const offset = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= max; d++) {
    if (d > MAX_EDIT_DISTANCE) break;
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]) ? v[offset + k + 1] : v[offset + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && A[start + x] === B[start + y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
    if (found >= 0) break;
  }
  if (found < 0) return [{ aStart: start, aEnd: endA, bStart: start, bEnd: endB }];

  // Backtrack to collect matched (diagonal) runs, then turn the gaps between them into hunks.
  const matches: [number, number][] = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d--) {
    const vd = trace[d];
    const k = x - y;
    const prevK = k === -d || (k !== d && vd[offset + k - 1] < vd[offset + k + 1]) ? k + 1 : k - 1;
    const prevX = vd[offset + prevK];
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      x--;
      y--;
      matches.push([x, y]);
    }
    x = prevX;
    y = prevY;
  }
  while (x > 0 && y > 0) {
    x--;
    y--;
    matches.push([x, y]);
  }
  matches.reverse();

  const hunks: Hunk[] = [];
  let ai = 0;
  let bi = 0;
  for (const [mx, my] of [...matches, [n, m] as [number, number]]) {
    if (mx > ai || my > bi) hunks.push({ aStart: start + ai, aEnd: start + mx, bStart: start + bi, bEnd: start + my });
    ai = mx + 1;
    bi = my + 1;
  }
  return hunks;
}

export type Merge3Result = { clean: true; text: string } | { clean: false; conflicts: number };

interface SideHunk extends Hunk {
  side: 0 | 1;
}

function conflicts(a: Hunk, b: Hunk): boolean {
  if (a.aStart < b.aEnd && b.aStart < a.aEnd) return true;
  if (a.aStart === b.aStart) return true;
  // An insertion right at the edge of the other side's change has no defined order.
  if (a.aStart === a.aEnd && (a.aStart === b.aEnd || a.aStart === b.aStart)) return true;
  if (b.aStart === b.aEnd && (b.aStart === a.aEnd || b.aStart === a.aStart)) return true;
  return false;
}

/**
 * Three-way merge of text. Changes from both sides apply when their base ranges do not overlap
 * (or overlap with identical results). Otherwise the merge reports conflicts and produces no text:
 * the caller keeps both versions instead of writing conflict markers into a note.
 */
export function merge3(base: string, ours: string, theirs: string): Merge3Result {
  if (ours === theirs) return { clean: true, text: ours };
  if (base === ours) return { clean: true, text: theirs };
  if (base === theirs) return { clean: true, text: ours };
  const O = splitLines(base);
  const A = splitLines(ours);
  const B = splitLines(theirs);
  const all: SideHunk[] = [
    ...diffLines(O, A).map((h) => ({ ...h, side: 0 as const })),
    ...diffLines(O, B).map((h) => ({ ...h, side: 1 as const })),
  ].sort((x, y) => x.aStart - y.aStart || x.aEnd - y.aEnd || x.side - y.side);

  const out: string[] = [];
  let pos = 0;
  let nConflicts = 0;
  let i = 0;
  while (i < all.length) {
    const group = [all[i]];
    let lo = all[i].aStart;
    let hi = all[i].aEnd;
    i++;
    while (i < all.length && group.some((g) => conflicts(g, all[i]))) {
      lo = Math.min(lo, all[i].aStart);
      hi = Math.max(hi, all[i].aEnd);
      group.push(all[i]);
      i++;
    }
    for (let p = pos; p < lo; p++) out.push(O[p]);
    const sides = new Set(group.map((g) => g.side));
    // Text one side produces for base range [lo, hi): its hunks plus untouched base lines between them.
    const render = (side: 0 | 1): string[] => {
      const src = side === 0 ? A : B;
      const res: string[] = [];
      let p = lo;
      for (const h of group.filter((g) => g.side === side)) {
        for (; p < h.aStart; p++) res.push(O[p]);
        for (let q = h.bStart; q < h.bEnd; q++) res.push(src[q]);
        p = h.aEnd;
      }
      for (; p < hi; p++) res.push(O[p]);
      return res;
    };
    if (sides.size === 1) {
      out.push(...render(group[0].side));
    } else {
      const a = render(0);
      const b = render(1);
      if (a.length === b.length && a.every((l, j) => l === b[j])) out.push(...a);
      else nConflicts++;
    }
    pos = hi;
  }
  if (nConflicts) return { clean: false, conflicts: nConflicts };
  for (let p = pos; p < O.length; p++) out.push(O[p]);
  return { clean: true, text: out.join('') };
}
