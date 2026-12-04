import { isAlias, isMap, isScalar, isSeq, parseDocument, stringify, type Node, type Pair, type Scalar, type YAMLMap, type YAMLSeq } from 'yaml';

/**
 * Surgical edits of a YAML mapping: a change rewrites only the lines of the entries it touches,
 * so comments, spacing, quoting, key order, blank lines and line endings elsewhere stay byte for
 * byte. `patchYaml` diffs the parsed value against the wanted one, turns the difference into
 * path-addressed operations and applies them one at a time to the source text.
 */

export type PathKey = string | number;
type Plain = Record<string, unknown>;

type Op =
  | { op: 'set'; path: PathKey[]; apath: PathKey[]; value: unknown }
  | { op: 'delete'; path: PathKey[]; apath: PathKey[] }
  | { op: 'rename'; path: PathKey[]; apath: PathKey[]; key: string }
  | { op: 'insertKey'; path: PathKey[]; apath: PathKey[]; key: string; value: unknown; before: string | null }
  | { op: 'insertItem'; path: PathKey[]; apath: PathKey[]; index: number; value: unknown }
  | { op: 'reorder'; path: PathKey[]; apath: PathKey[]; order: string[] };

export function isPlainObject(v: unknown): v is Plain {
  return typeof v === 'object' && v !== null && !Array.isArray(v) && !(v instanceof Date);
}

/** Drops `undefined` object values (and turns undefined list items into null), as YAML cannot hold them. */
export function normalizeValue(v: unknown): unknown {
  if (Array.isArray(v)) return v.map((x) => (x === undefined ? null : normalizeValue(x)));
  if (isPlainObject(v)) {
    const out: Plain = {};
    for (const [k, x] of Object.entries(v)) if (x !== undefined) out[k] = normalizeValue(x);
    return out;
  }
  return v;
}

/** Order-sensitive deep equality of plain YAML values. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === 'number' && typeof b === 'number') return Number.isNaN(a) && Number.isNaN(b);
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!sameValue(a[i], b[i])) return false;
    return true;
  }
  if (isPlainObject(a)) {
    if (!isPlainObject(b)) return false;
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    for (let i = 0; i < ka.length; i++) if (ka[i] !== kb[i] || !sameValue(a[ka[i]], b[kb[i]])) return false;
    return true;
  }
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  return false;
}

function getIn(root: unknown, path: PathKey[]): unknown {
  let cur = root;
  for (const k of path) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<PathKey, unknown>)[k];
  }
  return cur;
}

// ---- diff ----

function diffValue(path: PathKey[], apath: PathKey[], b: unknown, a: unknown, out: Op[]): void {
  if (sameValue(b, a)) return;
  if (isPlainObject(b) && isPlainObject(a) && Object.keys(b).length && Object.keys(a).length) return diffObject(path, apath, b, a, out);
  if (Array.isArray(b) && Array.isArray(a) && b.length && a.length) return diffArray(path, apath, b, a, out);
  out.push({ op: 'set', path, apath, value: a });
}

function diffObject(path: PathKey[], apath: PathKey[], b: Plain, a: Plain, out: Op[]): void {
  const bk = Object.keys(b);
  const ak = Object.keys(a);
  const removed = bk.filter((k) => !(k in a));
  const added = ak.filter((k) => !(k in b));
  // A key that disappears where a new one appears at the same position is a rename, so the entry keeps its place.
  const renamed = new Map<string, string>();
  if (removed.length && removed.length === added.length && removed.every((k, j) => bk.indexOf(k) === ak.indexOf(added[j]))) {
    removed.forEach((k, j) => renamed.set(k, added[j]));
  }
  for (const k of removed) {
    const to = renamed.get(k);
    if (to !== undefined) out.push({ op: 'rename', path: [...path, k], apath: [...apath, to], key: to });
    else out.push({ op: 'delete', path: [...path, k], apath: [...apath, k] });
  }
  const cur = bk.filter((k) => k in a || renamed.has(k)).map((k) => renamed.get(k) ?? k);
  for (const k of cur) {
    const from = [...renamed].find(([, to]) => to === k)?.[0] ?? k;
    diffValue([...path, k], [...apath, k], b[from], a[k], out);
  }
  const renamedTo = new Set(renamed.values());
  for (const k of ak) {
    if (k in b || renamedTo.has(k)) continue;
    // Insert after the closest preceding key that already exists, so a new key lands where the wanted order puts it.
    const i = ak.indexOf(k);
    let before: string | null = null;
    for (let j = i + 1; j < ak.length; j++) {
      if (cur.includes(ak[j])) {
        before = ak[j];
        break;
      }
    }
    if (before !== null) {
      // Only insert before a key when every key ahead of the new one already precedes `before`; otherwise append and let reorder fix it.
      const prevExisting = ak.slice(0, i).filter((x) => cur.includes(x));
      const lastPrev = prevExisting.length ? cur.indexOf(prevExisting[prevExisting.length - 1]) : -1;
      if (lastPrev >= cur.indexOf(before)) before = null;
    }
    out.push({ op: 'insertKey', path, apath, key: k, value: a[k], before });
    if (before === null) cur.push(k);
    else cur.splice(cur.indexOf(before), 0, k);
  }
  if (cur.length === ak.length && cur.some((k, i) => k !== ak[i])) out.push({ op: 'reorder', path, apath, order: ak });
}

/** Longest common subsequence of two lists under `sameValue`, as matched index pairs. */
function lcs(b: unknown[], a: unknown[]): [number, number][] {
  const n = b.length;
  const m = a.length;
  const t: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) t[i][j] = sameValue(b[i], a[j]) ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]);
  const pairs: [number, number][] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (sameValue(b[i], a[j])) {
      pairs.push([i, j]);
      i++;
      j++;
    } else if (t[i + 1][j] >= t[i][j + 1]) i++;
    else j++;
  }
  return pairs;
}

function diffArray(path: PathKey[], apath: PathKey[], b: unknown[], a: unknown[], out: Op[]): void {
  if (b.length === a.length) {
    for (let i = 0; i < b.length; i++) diffValue([...path, i], [...apath, i], b[i], a[i], out);
    return;
  }
  if (b.length * a.length > 40_000) {
    out.push({ op: 'set', path, apath, value: a });
    return;
  }
  const anchors = lcs(b, a);
  anchors.push([b.length, a.length]);
  // Segments between matched items, processed from the end so earlier indexes stay valid.
  const segments: { i0: number; m: number; j0: number; n: number }[] = [];
  let pi = 0;
  let pj = 0;
  for (const [i, j] of anchors) {
    if (i > pi || j > pj) segments.push({ i0: pi, m: i - pi, j0: pj, n: j - pj });
    pi = i + 1;
    pj = j + 1;
  }
  for (const s of segments.reverse()) {
    const common = Math.min(s.m, s.n);
    for (let k = s.m - 1; k >= common; k--) out.push({ op: 'delete', path: [...path, s.i0 + k], apath: [...apath, s.j0 + common] });
    for (let k = common; k < s.n; k++) out.push({ op: 'insertItem', path, apath, index: s.i0 + k, value: a[s.j0 + k] });
    for (let k = 0; k < common; k++) diffValue([...path, s.i0 + k], [...apath, s.j0 + k], b[s.i0 + k], a[s.j0 + k], out);
  }
}

// ---- text helpers ----

class Fallback extends Error {
  constructor(readonly depth: number) {
    super('fallback');
  }
}

interface Entry {
  /** Container holding the entry. */
  parent: YAMLMap | YAMLSeq;
  pair?: Pair;
  /** Every pair with the same key, last one winning. */
  dupes?: Pair[];
  item?: Node;
  value: Node | null;
}

const PLAIN_KEY = /^[A-Za-z0-9_][A-Za-z0-9_ .\-/]*$/;
const FLOW_SAFE = /^[A-Za-z_][\w .\-/]*$/;

function keyName(pair: Pair): string | null {
  const k = pair.key as unknown;
  if (isScalar(k)) return String(k.value);
  if (k === null || k === undefined) return '';
  if (typeof k === 'string' || typeof k === 'number') return String(k);
  return null;
}

function rangeOf(n: unknown): [number, number, number] | null {
  const r = (n as { range?: [number, number, number] } | null)?.range;
  return r ?? null;
}

class Editor {
  src: string;
  constructor(src: string, readonly nl: string, readonly after: Plain) {
    this.src = src;
  }

  lineStart(i: number): number {
    return this.src.lastIndexOf('\n', i - 1) + 1;
  }
  lineEnd(i: number): number {
    const k = this.src.indexOf('\n', i);
    return k < 0 ? this.src.length : k + 1;
  }
  column(i: number): number {
    return i - this.lineStart(i);
  }
  /** Offset just past the last line of a value: its range end when that already ends a line, else that line's end. */
  valueEnd(node: unknown, fallbackPos: number): number {
    const r = rangeOf(node);
    const end = r ? r[1] : fallbackPos;
    if (end > 0 && this.src[end - 1] === '\n') return end;
    return this.lineEnd(end);
  }
  replace(start: number, end: number, text: string): void {
    this.src = this.src.slice(0, start) + text + this.src.slice(end);
  }
  /** Indents every line after the first, converting line breaks to the block's own. */
  indentRest(text: string, indent: number): string {
    const pad = ' '.repeat(indent);
    return text.split('\n').map((l, i) => (i === 0 || l === '' ? l : pad + l)).join(this.nl);
  }

  parse() {
    const doc = parseDocument(this.src, { uniqueKeys: false });
    if (doc.errors.length) throw new Error(`Invalid frontmatter: ${doc.errors[0].message}`);
    return doc;
  }

  /** Finds the container and entry at `path`. Throws Fallback(depth) where the path runs into an alias or a non-collection. */
  locate(root: unknown, path: PathKey[]): Entry {
    let node = root;
    let entry: Entry | null = null;
    for (let d = 0; d < path.length; d++) {
      if (isAlias(node)) throw new Fallback(d - 1);
      const k = path[d];
      if (isMap(node)) {
        const dupes = node.items.filter((p) => keyName(p) === String(k));
        if (!dupes.length) throw new Fallback(d - 1);
        const pair = dupes[dupes.length - 1];
        entry = { parent: node, pair, dupes, value: (pair.value as Node | null) ?? null };
      } else if (isSeq(node) && typeof k === 'number') {
        const item = node.items[k] as Node | undefined;
        if (!item) throw new Fallback(d - 1);
        entry = { parent: node, item, value: item };
      } else throw new Fallback(d - 1);
      node = entry.value;
    }
    if (!entry) throw new Fallback(-1);
    return entry;
  }

  /** Text of a value written after "key: " (block context), continuation lines indented by `indent`. */
  blockValueText(value: unknown, indent: number, style?: string): string {
    if (typeof value === 'string' && !value.includes('\n') && style === 'QUOTE_DOUBLE') return JSON.stringify(value);
    if (typeof value === 'string' && !value.includes('\n') && style === 'QUOTE_SINGLE') return `'${value.replace(/'/g, "''")}'`;
    const s = stringify({ x: value }, { lineWidth: 0 }).replace(/\n$/, '');
    if (!s.startsWith('x: ')) throw new Fallback(-2);
    return this.indentRest(s.slice(3), indent);
  }

  flowScalar(value: unknown, style?: string): string {
    if (value === null) return 'null';
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    const s = String(value);
    if (style === 'QUOTE_SINGLE' && !s.includes('\n')) return `'${s.replace(/'/g, "''")}'`;
    if (style !== 'QUOTE_DOUBLE' && FLOW_SAFE.test(s) && !/^(true|false|null|yes|no|on|off|~)$/i.test(s) && !/\s$/.test(s)) return s;
    return JSON.stringify(s);
  }

  flowCollection(value: unknown, original: string): string {
    let s = stringify(value, { lineWidth: 0, collectionStyle: 'flow' }).replace(/\n$/, '');
    // The library pads brackets ("[ a, b ]"); keep the note's own spacing.
    if (/^[[{]\S/.test(original)) s = s.replace(/^([[{]) /, '$1').replace(/ ([\]}])$/, '$1');
    return s.replace(/\n/g, this.nl);
  }

  keyText(key: string, original?: string): string {
    if (original?.startsWith('"')) return JSON.stringify(key);
    if (original?.startsWith("'")) return `'${key.replace(/'/g, "''")}'`;
    if (PLAIN_KEY.test(key) && !/\s$/.test(key) && !/^(true|false|null|~)$/i.test(key) && !/^[\d.]+$/.test(key)) return key;
    return JSON.stringify(key);
  }

  /** Column of the "-" that starts a block sequence item. */
  dashOf(item: Node): number {
    const r = rangeOf(item);
    if (!r) throw new Fallback(-2);
    let i = r[0] - 1;
    while (i >= 0 && (this.src[i] === ' ' || this.src[i] === '\t')) i--;
    if (this.src[i] !== '-') throw new Fallback(-2);
    return i;
  }

  /** A whole map entry, "key: value", at the given indent, ending with a line break. */
  pairText(keySrc: string, value: unknown, indent: number): string {
    const s = stringify({ x: value }, { lineWidth: 0 }).replace(/\n$/, '');
    return ' '.repeat(indent) + keySrc + this.indentRest(s.slice(1), indent) + this.nl;
  }

  /** A whole sequence item, "- value", at the given indent, ending with a line break. */
  itemText(value: unknown, indent: number): string {
    const s = stringify([value], { lineWidth: 0 }).replace(/\n$/, '');
    return ' '.repeat(indent) + this.indentRest(s, indent) + this.nl;
  }

  /** Lines of one block map entry: from its key's line through its value's last line. */
  pairLines(pair: Pair): [number, number] {
    const kr = rangeOf(pair.key);
    if (!kr) throw new Fallback(-2);
    return [this.lineStart(kr[0]), this.valueEnd(pair.value, kr[1])];
  }

  itemLines(item: Node): [number, number] {
    const dash = this.dashOf(item);
    return [this.lineStart(dash), this.valueEnd(item, dash)];
  }

  // ---- operations ----

  run(op: Op): void {
    const doc = this.parse();
    const root = doc.contents;
    if (op.path.length === 0 && op.op !== 'insertKey' && op.op !== 'reorder') throw new Fallback(-1);
    switch (op.op) {
      case 'set': return this.set(root, op.path, op.value);
      case 'delete': return this.remove(root, op.path, op.apath);
      case 'rename': return this.rename(root, op.path, op.key);
      case 'insertKey': return this.insertKey(root, op.path, op.key, op.value, op.before);
      case 'insertItem': return this.insertItem(root, op.path, op.index, op.value);
      case 'reorder': return this.reorder(root, op.path, op.order);
    }
  }

  container(root: unknown, path: PathKey[]): unknown {
    return path.length ? this.locate(root, path).value : root;
  }

  set(root: unknown, path: PathKey[], value: unknown): void {
    const e = this.locate(root, path);
    const node = e.value;
    const parentFlow = !!(e.parent as { flow?: boolean }).flow;
    const r = rangeOf(node);
    const scalarNode = isScalar(node) && r && r[1] > r[0] ? (node as Scalar) : null;
    const isScalarValue = value === null || ['string', 'number', 'boolean'].includes(typeof value);
    const block = scalarNode && (scalarNode.type === 'BLOCK_LITERAL' || scalarNode.type === 'BLOCK_FOLDED');
    if (parentFlow) {
      if (scalarNode && !block && isScalarValue) return this.replace(r![0], r![1], this.flowScalar(value, scalarNode.type));
      throw new Fallback(path.length - 2);
    }
    if (scalarNode && isScalarValue) {
      // Continuation lines of a multi-line value indent from the key, or from the item's dash.
      const indent = e.pair ? this.column(rangeOf(e.pair.key)![0]) : this.column(this.dashOf(e.item!));
      const keepBreak = this.src[r![1] - 1] === '\n';
      return this.replace(r![0], r![1], this.blockValueText(value, indent, block ? undefined : scalarNode.type) + (keepBreak ? this.nl : ''));
    }
    // Flow collections replaced by a collection stay in flow style.
    if (r && (isMap(node) || isSeq(node)) && (node as { flow?: boolean }).flow && (Array.isArray(value) || isPlainObject(value))) {
      return this.replace(r[0], r[1], this.flowCollection(value, this.src.slice(r[0], r[1])));
    }
    if (e.pair) {
      const [s, end] = this.pairLines(e.pair);
      const kr = rangeOf(e.pair.key)!;
      return this.replace(s, end, this.pairText(this.src.slice(kr[0], kr[1]), value, this.column(kr[0])));
    }
    const [s, end] = this.itemLines(e.item!);
    this.replace(s, end, this.itemText(value, this.column(this.dashOf(e.item!))));
  }

  remove(root: unknown, path: PathKey[], apath: PathKey[]): void {
    const e = this.locate(root, path);
    const parent = e.parent as YAMLMap | YAMLSeq;
    if ((parent as { flow?: boolean }).flow) throw new Fallback(path.length - 2);
    if (parent.items.length - (e.dupes?.length ?? 1) <= 0 && path.length > 1) {
      // An emptied block collection would read back as null; write it as {} or [].
      const containerValue = getIn(this.after, apath.slice(0, -1));
      return this.set(root, path.slice(0, -1), containerValue ?? (isSeq(parent) ? [] : {}));
    }
    if (e.pair) {
      for (const p of [...e.dupes!].reverse()) {
        const [s, end] = this.pairLines(p);
        this.replace(s, end, '');
      }
      return;
    }
    const [s, end] = this.itemLines(e.item!);
    this.replace(s, end, '');
  }

  rename(root: unknown, path: PathKey[], key: string): void {
    const e = this.locate(root, path);
    if (!e.pair || (e.parent as { flow?: boolean }).flow) throw new Fallback(path.length - 2);
    const kr = rangeOf(e.pair.key);
    if (!kr) throw new Fallback(path.length - 2);
    const shadowed = e.dupes!.slice(0, -1);
    this.replace(kr[0], kr[1], this.keyText(key, this.src.slice(kr[0], kr[1])));
    for (const p of [...shadowed].reverse()) {
      const [s, end] = this.pairLines(p);
      this.replace(s, end, '');
    }
  }

  insertKey(root: unknown, path: PathKey[], key: string, value: unknown, before: string | null): void {
    const map = this.container(root, path);
    if (path.length === 0 && (map === null || map === undefined)) {
      this.src += this.pairText(this.keyText(key), value, 0);
      return;
    }
    if (!isMap(map) || map.flow || !map.items.length) throw new Fallback(path.length - 1);
    const first = rangeOf(map.items[0].key);
    if (!first) throw new Fallback(path.length - 1);
    const indent = this.column(first[0]);
    const text = this.pairText(this.keyText(key), value, indent);
    const target = before === null ? null : map.items.find((p) => keyName(p) === before);
    if (target) {
      const kr = rangeOf(target.key)!;
      this.replace(this.lineStart(kr[0]), this.lineStart(kr[0]), text);
      return;
    }
    const last = map.items[map.items.length - 1];
    const end = this.pairLines(last)[1];
    this.replace(end, end, text);
  }

  insertItem(root: unknown, path: PathKey[], index: number, value: unknown): void {
    const seq = this.container(root, path);
    if (!isSeq(seq) || seq.flow || !seq.items.length) throw new Fallback(path.length - 1);
    const indent = this.column(this.dashOf(seq.items[0] as Node));
    const text = this.itemText(value, indent);
    if (index < seq.items.length) {
      const at = this.lineStart(this.dashOf(seq.items[index] as Node));
      this.replace(at, at, text);
      return;
    }
    const end = this.itemLines(seq.items[seq.items.length - 1] as Node)[1];
    this.replace(end, end, text);
  }

  reorder(root: unknown, path: PathKey[], order: string[]): void {
    const map = this.container(root, path);
    if (!isMap(map) || map.flow) throw new Fallback(path.length - 1);
    const chunks = map.items.map((p) => {
      const [s, e] = this.pairLines(p);
      return { key: keyName(p), s, e };
    });
    if (chunks.some((c) => c.key === null)) throw new Fallback(path.length - 1);
    // Inside a group, comment lines right above the first entry belong to it; at the top they head the block.
    if (path.length) {
      const col = this.column(rangeOf(map.items[0].key)![0]);
      let s = chunks[0].s;
      while (s > 0) {
        const prev = this.lineStart(s - 1);
        const line = this.src.slice(prev, s);
        if (!new RegExp(`^ {${col}}#`).test(line)) break;
        s = prev;
      }
      chunks[0].s = s;
    }
    const regionStart = chunks[0].s;
    const regionEnd = chunks[chunks.length - 1].e;
    // Comment and blank lines between entries travel with the entry that follows them.
    const pieces = chunks.map((c, i) => ({ key: c.key!, text: this.src.slice(i === 0 ? c.s : chunks[i - 1].e, c.e) }));
    const byKey = new Map<string, string[]>();
    for (const p of pieces) {
      const list = byKey.get(p.key) ?? [];
      list.push(p.text);
      byKey.set(p.key, list);
    }
    const out: string[] = [];
    for (const k of order) {
      const list = byKey.get(k);
      if (!list) throw new Fallback(path.length - 1);
      out.push(...list);
      byKey.delete(k);
    }
    for (const rest of byKey.values()) out.push(...rest);
    this.replace(regionStart, regionEnd, out.join(''));
  }
}

function runWithFallback(ed: Editor, op: Op, done: PathKey[][]): void {
  if (done.some((p) => p.length <= op.path.length && p.every((k, i) => op.path[i] === k))) return;
  try {
    ed.run(op);
  } catch (err) {
    if (!(err instanceof Fallback)) throw err;
    // Replace the closest enclosing entry the editor can address with its wanted value.
    const containerOp = op.op === 'insertKey' || op.op === 'insertItem' || op.op === 'reorder';
    let depth = err.depth === -2 ? op.path.length - (containerOp ? 1 : 2) : err.depth;
    if (containerOp) depth = Math.min(depth, op.path.length - 1);
    for (let d = Math.max(depth, 0); d >= 0; d--) {
      const prefix = op.path.slice(0, d + 1);
      const aprefix = op.apath.slice(0, d + 1);
      if (!prefix.length) break;
      try {
        ed.set(ed.parse().contents, prefix, getIn(ed.after, aprefix));
        done.push(prefix);
        return;
      } catch (e2) {
        if (!(e2 instanceof Fallback)) throw e2;
      }
    }
    throw new Error('unsupported frontmatter edit');
  }
}

/**
 * Rewrites YAML source `src` (a mapping, or empty) so it parses to `after`, touching only the
 * entries that differ. Returns null when the source cannot be edited in place (for example a
 * top-level flow mapping), so the caller can fall back to re-serializing.
 */
export function patchYaml(src: string, after: Plain): string | null {
  const nl = src.includes('\r\n') ? '\r\n' : '\n';
  const added = src !== '' && !src.endsWith('\n');
  const doc = parseDocument(src, { uniqueKeys: false });
  if (doc.errors.length) throw new Error(`Invalid frontmatter: ${doc.errors[0].message}`);
  const contents = doc.contents;
  if (contents !== null && !(isMap(contents) && !contents.flow)) return null;
  const before = contents === null ? {} : (doc.toJS() as Plain);
  const want = normalizeValue(after) as Plain;
  const ops: Op[] = [];
  diffValue([], [], before, want, ops);
  if (!ops.length) return src;
  // A top-level "set" can only come from an empty object on one side, which callers handle.
  if (ops.some((o) => o.op === 'set' && o.path.length === 0)) {
    if (Object.keys(before).length) return null;
    ops.length = 0;
    for (const k of Object.keys(want)) ops.push({ op: 'insertKey', path: [], apath: [], key: k, value: want[k], before: null });
  }
  const ed = new Editor(added ? src + nl : src, nl, want);
  try {
    const done: PathKey[][] = [];
    const aliases = aliasPlan(contents, ops, want);
    for (const op of [...aliases.expand, ...ops.filter((o) => !aliases.carried(o))]) runWithFallback(ed, op, done);
    // An edit can still leave a difference behind (an anchor shared with an alias elsewhere); one more pass settles it.
    const again: Op[] = [];
    const now = readBack(ed.src);
    if (now === null) return null;
    diffValue([], [], now, want, again);
    const done2: PathKey[][] = [];
    for (const op of again) runWithFallback(ed, op, done2);
  } catch (err) {
    if (err instanceof Error && (err.message.startsWith('Invalid frontmatter') || err.message === 'unsupported frontmatter edit')) return null;
    throw err;
  }
  let out = ed.src;
  if (added && out.endsWith(nl)) out = out.slice(0, -nl.length);
  const got = readBack(out);
  return got !== null && sameValue(normalizeValue(got), want) ? out : null;
}

/** The value of YAML source, or null when it does not parse or an alias lost its anchor. */
function readBack(src: string): Plain | null {
  const doc = parseDocument(src, { uniqueKeys: false });
  if (doc.errors.length) return null;
  try {
    const v = doc.contents === null ? {} : doc.toJS();
    return isPlainObject(v) ? v : null;
  } catch {
    return null;
  }
}

/**
 * How operations meet aliases. An alias whose anchored value an operation touches is written out
 * in full first when its wanted value no longer matches the anchor's, so it keeps its value and
 * never points at an anchor that moved or vanished. An operation inside an alias whose wanted
 * value still matches the anchor's is carried by the anchor's own edit and skipped.
 */
function aliasPlan(root: unknown, ops: Op[], want: Plain): { expand: Op[]; carried: (op: Op) => boolean } {
  const anchors = new Map<string, PathKey[]>();
  const aliases: { path: PathKey[]; name: string }[] = [];
  const walk = (node: unknown, path: PathKey[]) => {
    const anchor = (node as { anchor?: string } | null)?.anchor;
    if (anchor) anchors.set(anchor, path);
    if (isAlias(node)) aliases.push({ path, name: node.source });
    else if (isMap(node)) for (const p of node.items) {
      const k = keyName(p);
      if (k !== null) walk(p.value, [...path, k]);
    }
    else if (isSeq(node)) node.items.forEach((it, i) => walk(it, [...path, i]));
  };
  walk(root, []);
  if (!aliases.length) return { expand: [], carried: () => false };
  const related = (a: PathKey[], b: PathKey[]) => {
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) if (a[i] !== b[i]) return false;
    return true;
  };
  const expand: Op[] = [];
  const kept: PathKey[][] = [];
  for (const al of aliases) {
    const target = anchors.get(al.name);
    if (!target) continue;
    const value = getIn(want, al.path);
    const anchored = getIn(want, target);
    if (anchored !== undefined && sameValue(anchored, value)) {
      kept.push(al.path);
      continue;
    }
    if (!ops.some((o) => related(o.path, target) || related(o.path, al.path))) continue;
    if (value !== undefined && !ops.some((o) => related(o.path, al.path) && o.path.length <= al.path.length)) expand.push({ op: 'set', path: al.path, apath: al.path, value });
  }
  const carried = (op: Op) => kept.some((p) => p.length <= op.path.length && related(p, op.path) && !(op.path.length === p.length && op.op !== 'set'));
  return { expand, carried };
}
