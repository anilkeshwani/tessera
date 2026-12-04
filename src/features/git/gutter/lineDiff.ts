/**
 * Line diff for the editor gutter. Trims the common head and tail, then runs Myers' O(ND)
 * algorithm on what is left. When the edit distance passes `maxCost` the middle becomes one
 * replaced block, so a pathological rewrite costs bounded time.
 */

export interface LineHunk {
  /** 0-based index of the first old line in the hunk, and how many old lines it covers. */
  oldStart: number;
  oldCount: number;
  /** Same for the new text. */
  newStart: number;
  newCount: number;
}

export type HunkKind = 'added' | 'modified' | 'deleted';

export function hunkKind(h: LineHunk): HunkKind {
  return h.oldCount === 0 ? 'added' : h.newCount === 0 ? 'deleted' : 'modified';
}

export function splitLines(text: string): string[] {
  if (text === '') return [];
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

export function diffLines(a: readonly string[], b: readonly string[], maxCost = 2000): LineHunk[] {
  let head = 0;
  const minLen = Math.min(a.length, b.length);
  while (head < minLen && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < minLen - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const aEnd = a.length - tail;
  const bEnd = b.length - tail;
  const n = aEnd - head;
  const m = bEnd - head;
  if (n === 0 && m === 0) return [];
  if (n === 0 || m === 0) return [{ oldStart: head, oldCount: n, newStart: head, newCount: m }];

  const script = myers(a, b, head, n, m, maxCost);
  if (!script) return [{ oldStart: head, oldCount: n, newStart: head, newCount: m }];
  return script;
}

/** Returns hunks, or null when the cost cap is hit. `x` indexes a and `y` indexes b, both relative to `off`. */
function myers(a: readonly string[], b: readonly string[], off: number, n: number, m: number, maxCost: number): LineHunk[] | null {
  const max = Math.min(n + m, maxCost);
  const mid = max + 1;
  const v = new Int32Array(2 * max + 3);
  // trace[d] holds v as it was before round d, for the diagonals -d-1 to d+1 only.
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= max && found < 0; d++) {
    trace.push(v.slice(mid - d - 1, mid + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[mid + k - 1] < v[mid + k + 1]) ? v[mid + k + 1] : v[mid + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[off + x] === b[off + y]) {
        x++;
        y++;
      }
      v[mid + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
  }
  if (found < 0) return null;

  const hunks: LineHunk[] = [];
  let cur: LineHunk | null = null;
  const edit = (ox: number, oy: number, dx: number, dy: number) => {
    if (cur && cur.oldStart === ox + dx && cur.newStart === oy + dy) {
      cur.oldStart = ox;
      cur.newStart = oy;
      cur.oldCount += dx;
      cur.newCount += dy;
    } else hunks.push((cur = { oldStart: ox, oldCount: dx, newStart: oy, newCount: dy }));
  };
  let x = n;
  let y = m;
  for (let d = found; d > 0; d--) {
    const vv = trace[d];
    const at = (k: number) => vv[k + d + 1];
    const k = x - y;
    const insertion = k === -d || (k !== d && at(k - 1) < at(k + 1));
    const prevK = insertion ? k + 1 : k - 1;
    const prevX = at(prevK);
    const prevY = prevX - prevK;
    if (insertion) edit(prevX, prevY, 0, 1);
    else edit(prevX, prevY, 1, 0);
    x = prevX;
    y = prevY;
  }
  return hunks.reverse().map((h) => ({ oldStart: h.oldStart + off, oldCount: h.oldCount, newStart: h.newStart + off, newCount: h.newCount }));
}
