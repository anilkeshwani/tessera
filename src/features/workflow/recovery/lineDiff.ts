export type DiffKind = 'equal' | 'add' | 'del';

export interface DiffOp {
  kind: DiffKind;
  text: string;
  /** One-based line numbers in the old and new text, set where the line exists on that side. */
  oldLine?: number;
  newLine?: number;
}

/** Above this many edits the Myers search stops and the changed middle is reported as one replacement. */
const MAX_EDITS = 1500;

type Raw = { kind: DiffKind; text: string };

function myers(a: string[], b: string[]): Raw[] | null {
  const n = a.length;
  const m = b.length;
  const max = Math.min(n + m, MAX_EDITS);
  const offset = max + 1;
  let v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice());
    const next = v;
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && next[offset + k - 1] < next[offset + k + 1])) x = next[offset + k + 1];
      else x = next[offset + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      next[offset + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
    if (found >= 0) break;
    v = next;
  }
  if (found < 0) return null;
  const out: Raw[] = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d--) {
    const vv = trace[d];
    const k = x - y;
    const prevK = k === -d || (k !== d && vv[offset + k - 1] < vv[offset + k + 1]) ? k + 1 : k - 1;
    const prevX = vv[offset + prevK];
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      out.push({ kind: 'equal', text: a[x - 1] });
      x--;
      y--;
    }
    if (x === prevX) out.push({ kind: 'add', text: b[y - 1] });
    else out.push({ kind: 'del', text: a[x - 1] });
    x = prevX;
    y = prevY;
  }
  while (x > 0 && y > 0) {
    out.push({ kind: 'equal', text: a[x - 1] });
    x--;
    y--;
  }
  return out.reverse();
}

/** Line diff with the Myers algorithm. Common prefix and suffix are trimmed first. */
export function lineDiff(oldText: string, newText: string): DiffOp[] {
  const a = oldText === '' ? [] : oldText.split('\n');
  const b = newText === '' ? [] : newText.split('\n');
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const midA = a.slice(pre, a.length - suf);
  const midB = b.slice(pre, b.length - suf);
  const mid =
    myers(midA, midB) ?? [...midA.map((text): Raw => ({ kind: 'del', text })), ...midB.map((text): Raw => ({ kind: 'add', text }))];
  const raw: Raw[] = [
    ...a.slice(0, pre).map((text): Raw => ({ kind: 'equal', text })),
    ...mid,
    ...a.slice(a.length - suf).map((text): Raw => ({ kind: 'equal', text })),
  ];
  let oi = 0;
  let ni = 0;
  return raw.map((r) => {
    const op: DiffOp = { ...r };
    if (r.kind !== 'add') op.oldLine = ++oi;
    if (r.kind !== 'del') op.newLine = ++ni;
    return op;
  });
}

export function diffStats(ops: DiffOp[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const o of ops) {
    if (o.kind === 'add') added++;
    else if (o.kind === 'del') removed++;
  }
  return { added, removed };
}

/** Collapses long runs of unchanged lines, keeping `context` lines around each change. Skipped runs become `null`. */
export function collapseContext(ops: DiffOp[], context = 3): (DiffOp | null)[] {
  const keep = new Array<boolean>(ops.length).fill(false);
  ops.forEach((o, i) => {
    if (o.kind === 'equal') return;
    for (let j = Math.max(0, i - context); j <= Math.min(ops.length - 1, i + context); j++) keep[j] = true;
  });
  const out: (DiffOp | null)[] = [];
  let skipping = false;
  ops.forEach((o, i) => {
    if (keep[i]) {
      out.push(o);
      skipping = false;
    } else if (!skipping) {
      out.push(null);
      skipping = true;
    }
  });
  return out;
}
