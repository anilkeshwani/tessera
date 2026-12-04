import { parseMarkdown } from '../metadata/parse';
import { getPath, resolvePath } from '../metadata/propertyPath';
import type { FileCache } from '../metadata/types';
import { foldBase, lowerFold, toFolded, toOriginal, unchanged, unfold, type FoldPatch } from './fold';
import { hasNegation, parseQuery, type QueryNode } from './query';
import type { SearchMatch, SearchOptions, SearchResult } from './types';

/**
 * One file known to the search index. `text` is the note folded at index time (accents stripped, case kept),
 * and `patch` rebuilds the original from it, so the index holds one copy of each note. All offsets inside
 * the core are offsets into `text`; results map them back to the original.
 */
interface Doc {
  path: string;
  name: string;
  /** Lowercase, accent-folded file name and path. */
  nameFold: string;
  pathFold: string;
  /** Aliases from the frontmatter, folded and joined by newlines. */
  aliases: string | null;
  mtime: number;
  ctime: number;
  text: string | null;
  patch: FoldPatch | null;
  /** End of the frontmatter block in `text`, 0 when there is none. */
  fmEnd: number;
  /** The text has a capital or final sigma, which plain toLowerCase would fold to "ς". */
  sigma: boolean;
  /** Slot in the postings. A doc gets a new id when its text changes, which retires its old postings. */
  id: number;
  lineStarts?: Int32Array;
  cache?: FileCache | null;
  tags?: string[];
}

export interface DocInput {
  path: string;
  mtime: number;
  ctime: number;
  /** Omitted: keep the text already stored. */
  text?: string | null;
}

export interface CoreQueryOptions extends Omit<SearchOptions, 'onResults'> {
  /** Path prefixes to leave out. */
  excluded?: string[];
  /** Milliseconds of work between pauses of `query()`; Infinity never pauses. Default 8. */
  sliceMs?: number;
  /** The clock for the recency boost. Default Date.now(). */
  now?: number;
}

type Target = 'default' | 'content' | 'name' | 'path' | 'tag' | 'value';

/** A query word in the forms the matchers need. */
interface Needle {
  /** Accents folded, case kept. */
  base: string;
  /** Accents folded, lowercase. */
  fold: string;
  /** As typed (NFC), and lowercased. */
  exact: string;
  exactLower: string;
  /** True when the word has accents or other characters that folding changes. */
  accented: boolean;
}

interface Compiled {
  /** Positive words and regexes, the ones that score and highlight. */
  index: Map<QueryNode, number>;
  needles: (Needle | null)[];
  lens: number[];
  /** The query as one folded string when it is only plain words, for the exact-title bonus. */
  plain: string | null;
  needleOf: (v: string) => Needle;
}

/** Hits of the doc being evaluated, as flat [start, end, term] triples, plus the best file-name weight per term. */
class Rec {
  hits: number[] = [];
  name: Float64Array;
  counts: Int32Array;
  constructor(terms: number, readonly cap: number) {
    this.name = new Float64Array(terms);
    this.counts = new Int32Array(terms);
  }
  reset(): void {
    this.hits.length = 0;
    this.name.fill(0);
    this.counts.fill(0);
  }
}

interface Ctx {
  doc: Doc;
  cs: boolean;
  exact: boolean;
  target: Target;
  start: number;
  end: number;
  values: string[];
  /** Null under a negation: nothing there scores or highlights. */
  rec: Rec | null;
  nameHit: { v: boolean };
  q: Compiled;
}

interface Scored {
  doc: Doc;
  body: Float32Array;
  name: Float32Array;
  prox: number;
  accent: number;
  case: number;
  nameHit: boolean;
  score: number;
}

// Field weights, BM25F style: what a hit in each place is worth relative to a hit in the body.
const W_NAME = 10;
const W_ALIAS = 8;
const W_PATH = 2;
const W_HEADING = 3;
const W_TAG = 3;
const W_PROP = 2;
const K1 = 1.2;
const B = 0.75;
/** Hits counted per word for scoring; more barely moves a saturated BM25 score. */
const SCORE_CAP = 6;
const FIRST_CHUNK = 30;
/** Leading results whose text is read to refine the order of an index-answered query. */
const RERANK = 150;
const CHUNK = 100;

/** Lowercase with the same length as the input, so offsets into the copy are offsets into the original. */
export function lowerSameLength(s: string): string {
  const l = s.toLowerCase();
  if (l.length === s.length) return l;
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i].toLowerCase();
    out += c.length === 1 ? c : s[i];
  }
  return out;
}

function baseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

function stringList(v: unknown): string[] {
  if (v === null || v === undefined) return [];
  if (Array.isArray(v)) return v.flatMap(stringList);
  if (typeof v === 'object') return [];
  return [String(v)];
}

function compileRegex(source: string, cs: boolean): RegExp {
  return new RegExp(source, cs ? 'gm' : 'gim');
}

function isWord(c: number): boolean {
  return c < 128 ? (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 : c >= 0xc0;
}

/** 1 for a whole word, 0.7 for a word prefix, 0.4 for a hit inside a word. */
function wordWeight(t: string, s: number, e: number): number {
  const before = s === 0 || !isWord(t.charCodeAt(s - 1)) || !isWord(t.charCodeAt(s));
  const after = e >= t.length || !isWord(t.charCodeAt(e)) || !isWord(t.charCodeAt(e - 1));
  return before ? (after ? 1 : 0.7) : 0.4;
}

const FM_RE = /^---\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/;
const ALIAS_RE = /^(?:aliases|alias)[ \t]*:[ \t]*(.*)$/im;

/** The frontmatter's end and its aliases, without a YAML parser: inline lists, plain values and block lists. */
function frontmatter(t: string): { end: number; aliases: string[] } {
  if (!t.startsWith('---')) return { end: 0, aliases: [] };
  const m = FM_RE.exec(t);
  if (!m) return { end: 0, aliases: [] };
  const a = ALIAS_RE.exec(m[1]);
  const out: string[] = [];
  if (a) {
    const inline = a[1].trim();
    if (inline) {
      for (const x of inline.replace(/^\[|\]$/g, '').split(',')) out.push(x);
    } else {
      for (const line of m[1].slice(a.index + a[0].length + 1).split('\n')) {
        const item = /^\s+-\s*(.*)$/.exec(line);
        if (!item) break;
        out.push(item[1]);
      }
    }
  }
  return { end: m[0].length, aliases: out.map((x) => x.trim().replace(/^["']|["']$/g, '')).filter(Boolean) };
}

/** Smallest span of text holding one hit of every word found, against the span the words would take side by side. */
function proximity(pos: number[], lens: number[]): number {
  const n = pos.length / 2;
  if (n < 2) return 0;
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => pos[a * 2] - pos[b * 2]);
  const want = new Set<number>();
  for (let i = 0; i < n; i++) want.add(pos[i * 2 + 1]);
  if (want.size < 2) return 0;
  let ideal = want.size - 1;
  for (const t of want) ideal += lens[t];
  const have = new Map<number, number>();
  let best = Infinity;
  let l = 0;
  for (let r = 0; r < n; r++) {
    const tr = pos[order[r] * 2 + 1];
    have.set(tr, (have.get(tr) ?? 0) + 1);
    while (have.size === want.size) {
      const pl = pos[order[l] * 2];
      const last = order[r];
      best = Math.min(best, pos[last * 2] + lens[pos[last * 2 + 1]] - pl);
      const tl = pos[order[l] * 2 + 1];
      const c = have.get(tl)! - 1;
      if (c) have.set(tl, c);
      else have.delete(tl);
      l++;
    }
  }
  return best === Infinity ? 0 : Math.min(1, ideal / best);
}

interface Post {
  a: Int32Array;
  n: number;
}

/** A tag's first segment is also posted with its "#", so tag: queries narrow to notes that have it. */
const TAG_PREFIX = '#';

// Must agree with isWord: these split the folded text into the words the index stores.
const NON_WORD = /[^0-9A-Za-z_\u00c0-\uffff]+/;
const NON_WORD_ONE = /[^0-9A-Za-z_\u00c0-\uffff]/;

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}

function isSpace(c: number): boolean {
  return c === 32 || c === 9 || c === 10 || c === 13;
}

function isHeadingAt(t: string, ls: number): boolean {
  let j = ls;
  while (t.charCodeAt(j) === 35 && j - ls < 7) j++;
  const c = t.charCodeAt(j);
  return j > ls && j - ls <= 6 && (c === 32 || c === 9);
}

const now = typeof performance !== 'undefined' ? () => performance.now() : () => Date.now();

/** The full-text index and query evaluator. Runs inside the search worker, or on the main thread as a fallback. */
export class SearchCore {
  private docs = new Map<string, Doc>();
  private regexCache = new Map<string, RegExp>();
  // Lowercase and original text of the doc being evaluated. Only the folded text is stored; lowering
  // one doc per query costs about 1 ms per MB, and the original is rebuilt only for regexes.
  private lowerFor: Doc | null = null;
  private lowerText = '';
  private origFor: Doc | null = null;
  private origText = '';

  private lower(d: Doc): string {
    if (this.lowerFor !== d) {
      this.lowerText = this.lowerOf(d);
      this.lowerFor = d;
    }
    return this.lowerText;
  }

  private lowerOf(d: Doc): string {
    const t = d.text!;
    const l = t.toLowerCase();
    return l.length !== t.length || d.sigma ? lowerFold(t) : l;
  }

  private original(d: Doc): string {
    if (!d.patch) return d.text!;
    if (this.origFor !== d) {
      this.origText = unfold(d.text!, d.patch);
      this.origFor = d;
    }
    return this.origText;
  }

  private dropCopies(): void {
    this.lowerFor = this.origFor = null;
    this.lowerText = this.origText = '';
  }

  // ---- inverted index ----
  // Folded lowercase word -> postings, one int each: doc id << 8 | field-weighted count (capped at 255). A word query reads its
  // postings instead of scanning every note, which keeps common words fast; the text is scanned only for
  // the notes shown. Retired ids stay in the postings until a compaction drops them.
  private dict = new Map<string, Post>();
  private byId: (Doc | undefined)[] = [];
  private dead = 0;
  private dictVersion = 0;
  private tokCache = new Map<string, { v: number; toks: string[] }>();
  private textChars = 0;
  private textDocs = 0;

  get size(): number {
    return this.docs.size;
  }

  clear(): void {
    this.docs.clear();
    this.dict.clear();
    this.byId = [];
    this.dead = 0;
    this.dictVersion++;
    this.tokCache.clear();
    this.textChars = this.textDocs = 0;
  }

  private retire(d: Doc): void {
    if (d.id >= 0) {
      this.byId[d.id] = undefined;
      this.dead++;
    }
    if (d.text !== null) {
      this.textChars -= d.text.length;
      this.textDocs--;
    }
  }

  /** Adds `w` to the doc's count for `tok`; a doc's words are posted together, so its entry is the last one. */
  private post(tok: string, id: number, w: number): void {
    let p = this.dict.get(tok);
    if (!p) {
      // Long slices would keep the whole lowered note alive as their parent string.
      this.dict.set(tok.length > 12 ? [...tok].join('') : tok, (p = { a: new Int32Array(2), n: 0 }));
      this.dictVersion++;
    } else if (p.n && p.a[p.n - 1] >>> 8 === id) {
      const v = p.a[p.n - 1];
      p.a[p.n - 1] = (v & ~255) | Math.min(255, (v & 255) + w);
      return;
    }
    if (p.n + 1 > p.a.length) {
      const a = new Int32Array(Math.ceil(p.a.length * 1.5) + 1);
      a.set(p.a);
      p.a = a;
    }
    p.a[p.n++] = (id << 8) | Math.min(w, 255);
  }

  /** Gives the doc a fresh id and posts the words of its text with their field weights. */
  private indexDoc(d: Doc): void {
    d.id = this.byId.length;
    this.byId.push(d);
    if (d.text === null) return;
    this.textChars += d.text.length;
    this.textDocs++;
    const t = this.lowerOf(d);
    const id = d.id;
    const n = t.length;
    let head = isHeadingAt(t, 0);
    for (let i = 0; i < n; ) {
      const c = t.charCodeAt(i);
      if (!isWord(c)) {
        i++;
        if (c === 10) head = isHeadingAt(t, i);
        continue;
      }
      let j = i + 1;
      while (j < n && isWord(t.charCodeAt(j))) j++;
      const tok = t.slice(i, j);
      const tag = i >= d.fmEnd && i > 0 && t.charCodeAt(i - 1) === 35 && (i < 2 || isSpace(t.charCodeAt(i - 2)));
      this.post(tok, id, i < d.fmEnd ? W_PROP : head ? W_HEADING : tag ? W_TAG : 1);
      if (tag) this.post(TAG_PREFIX + tok, id, 1);
      i = j;
    }
    // Ids must fit in 24 bits next to the count.
    if ((this.dead > 1000 && this.dead > this.byId.length / 2) || this.byId.length > 0xfff000) this.compact();
  }

  /** Drops retired ids from the postings and renumbers the live docs. */
  private compact(): void {
    const map = new Int32Array(this.byId.length).fill(-1);
    const live: Doc[] = [];
    this.byId.forEach((d, i) => {
      if (!d) return;
      map[i] = live.length;
      d.id = live.length;
      live.push(d);
    });
    for (const [tok, p] of this.dict) {
      let k = 0;
      for (let i = 0; i < p.n; i++) {
        const id = map[p.a[i] >>> 8];
        if (id < 0) continue;
        p.a[k++] = (id << 8) | (p.a[i] & 255);
      }
      if (!k) this.dict.delete(tok);
      p.n = k;
      if (p.a.length > 8 && k < p.a.length / 4) p.a = p.a.slice(0, Math.max(2, k));
    }
    this.byId = live;
    this.dead = 0;
    this.dictVersion++;
    this.tokCache.clear();
  }

  /** Words in the dictionary that contain `piece`. Narrows a cached shorter piece while the user types. */
  private tokensFor(piece: string): string[] {
    const hit = this.tokCache.get(piece);
    if (hit && hit.v === this.dictVersion) return hit.toks;
    let from: string[] | null = null;
    for (const [k, e] of this.tokCache) if (e.v === this.dictVersion && piece.includes(k) && (!from || e.toks.length < from.length)) from = e.toks;
    const toks: string[] = [];
    const tagged = piece.charCodeAt(0) === 35;
    for (const tok of from ?? this.dict.keys()) if (tok.includes(piece) && (tagged || tok.charCodeAt(0) !== 35)) toks.push(tok);
    if (this.tokCache.size > 64) this.tokCache.clear();
    this.tokCache.set(piece, { v: this.dictVersion, toks });
    return toks;
  }

  /** Doc ids whose text holds every word piece of `fold`, or null when `fold` has no word characters. */
  private docsWith(fold: string): Uint8Array | null {
    const pieces = fold.split(NON_WORD).filter(Boolean);
    if (!pieces.length) return null;
    let mask: Uint8Array | null = null;
    for (const piece of pieces) {
      const m = new Uint8Array(this.byId.length);
      for (const tok of this.tokensFor(piece)) {
        const p = this.dict.get(tok)!;
        for (let i = 0; i < p.n; i++) m[p.a[i] >>> 8] = 1;
      }
      if (mask) for (let i = 0; i < m.length; i++) mask[i] &= m[i];
      else mask = m;
    }
    return mask;
  }

  /**
   * Docs with an inline tag starting with the first segment of `tag`, plus every doc with frontmatter,
   * whose tags the index does not see.
   */
  private tagged(tag: string): Uint8Array | null {
    const first = lowerFold(foldBase(tag).text).replace(/^#/, '').split('/')[0];
    if (!first || NON_WORD_ONE.test(first)) return null;
    const m = new Uint8Array(this.byId.length);
    for (const tok of this.tokensFor(TAG_PREFIX + first)) {
      const p = this.dict.get(tok)!;
      for (let i = 0; i < p.n; i++) m[p.a[i] >>> 8] = 1;
    }
    for (const d of this.docs.values()) if (d.fmEnd > 0) m[d.id] = 1;
    return m;
  }

  /** Adds docs whose file name or aliases contain `fold`. */
  private addNames(mask: Uint8Array, fold: string): void {
    for (const d of this.docs.values()) if (d.nameFold.includes(fold) || (d.aliases !== null && d.aliases.includes(fold))) mask[d.id] = 1;
  }

  /**
   * A superset of the docs that can match `n`, from the index, or null when the index cannot tell
   * (negations, regexes, properties, file and path operators).
   */
  private candidates(n: QueryNode, target: 'default' | 'content' | 'tag'): Uint8Array | null {
    switch (n.type) {
      case 'term': {
        const f = lowerFold(foldBase(n.value).text);
        const m = this.docsWith(target === 'tag' ? f.replace(/^#/, '') : f);
        if (m && target === 'default') this.addNames(m, f);
        return m;
      }
      case 'and': {
        let mask: Uint8Array | null = null;
        for (const c of n.children) {
          const m = this.candidates(c, target);
          if (!m) continue;
          if (mask) for (let i = 0; i < m.length; i++) mask[i] &= m[i];
          else mask = m;
        }
        return mask;
      }
      case 'or': {
        const mask = new Uint8Array(this.byId.length);
        for (const c of n.children) {
          const m = this.candidates(c, target);
          if (!m) return null;
          for (let i = 0; i < m.length; i++) mask[i] |= m[i];
        }
        return mask;
      }
      case 'op':
        if (n.op === 'file' || n.op === 'path') return null;
        if (n.op === 'tag') return n.child.type === 'term' ? this.tagged(n.child.value) : null;
        return this.candidates(n.child, n.op === 'content' || /^(line|block|section|task)/.test(n.op) ? 'content' : target);
      default:
        return null;
    }
  }

  /**
   * True when every word of the query can be answered from the postings alone: plain words (no quotes,
   * operators, regexes or properties) without match case or match accents, each a single run of word characters.
   */
  private indexable(n: QueryNode, opts: CoreQueryOptions, slots: Map<QueryNode, number>): boolean {
    switch (n.type) {
      case 'and':
      case 'or':
        return n.children.every((c) => this.indexable(c, opts, slots));
      case 'not':
        return this.indexable(n.child, opts, slots);
      case 'term': {
        if (n.phrase || opts.matchCase || opts.matchAccents) return false;
        const f = lowerFold(foldBase(n.value).text);
        if (!f || NON_WORD_ONE.test(f)) return false;
        slots.set(n, slots.size);
        return true;
      }
      default:
        return false;
    }
  }

  /** Scores a query answered from the postings: field-weighted counts per word and file-name and alias hits. */
  private *fromIndex(ast: QueryNode, q: Compiled, slots: Map<QueryNode, number>, excluded: string[], slice: number): Generator<null, Scored[]> {
    const N = this.byId.length;
    const S = slots.size;
    const tfw: Float32Array[] = [];
    const nm: Float32Array[] = [];
    const touched = new Uint8Array(N);
    const folds: string[] = [];
    for (const node of slots.keys()) folds.push(lowerFold(foldBase((node as { value: string }).value).text));
    for (let s = 0; s < S; s++) {
      const fold = folds[s];
      const tw = new Float32Array(N);
      for (const tok of this.tokensFor(fold)) {
        const ww = tok === fold ? 1 : tok.startsWith(fold) ? 0.7 : 0.4;
        const p = this.dict.get(tok)!;
        for (let i = 0; i < p.n; i++) {
          const id = p.a[i] >>> 8;
          tw[id] += (p.a[i] & 255) * ww;
          touched[id] = 1;
        }
      }
      const nw = new Float32Array(N);
      for (const d of this.docs.values()) {
        const at = d.nameFold.indexOf(fold);
        if (at >= 0) nw[d.id] = W_NAME * wordWeight(d.nameFold, at, at + fold.length);
        const al = d.aliases === null ? -1 : d.aliases.indexOf(fold);
        if (al >= 0) nw[d.id] = Math.max(nw[d.id], W_ALIAS * wordWeight(d.aliases!, al, al + fold.length));
        if (at >= 0 || al >= 0) touched[d.id] = 1;
      }
      tfw.push(tw);
      nm.push(nw);
    }
    const has = (n: QueryNode, id: number): boolean => {
      switch (n.type) {
        case 'and':
          return n.children.every((c) => has(c, id));
        case 'or':
          return n.children.some((c) => has(c, id));
        case 'not':
          return !has(n.child, id);
        default: {
          const s = slots.get(n)!;
          return tfw[s][id] > 0 || nm[s][id] > 0;
        }
      }
    };
    const all = hasNegation(ast);
    const T = q.needles.length;
    const slotOf = new Int32Array(T);
    for (const [node, t] of q.index) slotOf[t] = slots.get(node)!;
    const out: Scored[] = [];
    let t0 = now();
    for (let id = 0; id < N; id++) {
      if ((id & 1023) === 1023 && now() - t0 > slice) {
        yield null;
        t0 = now();
      }
      if (!all && !touched[id]) continue;
      const d = this.byId[id];
      if (!d || this.docs.get(d.path) !== d) continue;
      if (excluded.length && excluded.some((p) => d.path.startsWith(p))) continue;
      if (!has(ast, id)) continue;
      const body = new Float32Array(T);
      const name = new Float32Array(T);
      let nameHit = false;
      for (let t = 0; t < T; t++) {
        body[t] = tfw[slotOf[t]][id];
        name[t] = nm[slotOf[t]][id];
        if (name[t] > 0) nameHit = true;
      }
      out.push({ doc: d, body, name, prox: 0, accent: 1, case: 1, nameHit, score: 0 });
    }
    return out;
  }

  /** Evaluates the query against the text of every doc the index cannot rule out. */
  private *scan(ast: QueryNode, q: Compiled, opts: CoreQueryOptions, excluded: string[], slice: number): Generator<null, Scored[]> {
    const mask = this.candidates(ast, 'default');
    const docs = [...this.docs.values()];
    const rec = new Rec(q.needles.length, SCORE_CAP);
    const out: Scored[] = [];
    let t0 = now();
    try {
      for (let i = 0; i < docs.length; i++) {
        if ((i & 31) === 31 && now() - t0 > slice) {
          this.dropCopies();
          yield null;
          t0 = now();
        }
        const doc = docs[i];
        if (mask && !mask[doc.id]) continue;
        if (this.docs.get(doc.path) !== doc) continue;
        if (excluded.length && excluded.some((p) => doc.path.startsWith(p))) continue;
        rec.reset();
        const ctx = this.ctx(doc, opts, rec, q);
        if (!this.evaluate(ast, ctx)) continue;
        out.push(this.features(doc, rec, q, ctx.nameHit.v));
      }
    } finally {
      this.dropCopies();
    }
    return out;
  }

  set(items: DocInput[]): void {
    for (const it of items) {
      const known = this.docs.get(it.path);
      if (known && it.text !== undefined) this.retire(known);
      let d = this.docs.get(it.path);
      if (!d) {
        const name = baseName(it.path);
        d = {
          path: it.path, name, nameFold: lowerFold(foldBase(name).text), pathFold: lowerFold(foldBase(it.path).text), aliases: null,
          mtime: it.mtime, ctime: it.ctime, text: null, patch: null, fmEnd: 0, sigma: false, id: -1,
        };
        this.docs.set(it.path, d);
        if (it.text === undefined) this.indexDoc(d);
      }
      d.mtime = it.mtime || d.mtime;
      d.ctime = it.ctime || d.ctime;
      if (it.text !== undefined) {
        if (it.text === null) {
          d.text = null;
          d.patch = null;
        } else {
          const f = foldBase(it.text);
          d.text = f.text;
          d.patch = f.patch;
        }
        d.sigma = !!d.text && /[Σς]/.test(d.text);
        const fm = d.text ? frontmatter(d.text) : { end: 0, aliases: [] };
        d.fmEnd = fm.end;
        d.aliases = fm.aliases.length ? fm.aliases.map(lowerFold).join('\n') : null;
        d.lineStarts = undefined;
        d.cache = undefined;
        d.tags = undefined;
        this.indexDoc(d);
      }
    }
    this.dropCopies();
  }

  delete(paths: string[]): void {
    for (const p of paths) {
      const d = this.docs.get(p);
      if (!d) continue;
      this.retire(d);
      this.docs.delete(p);
    }
  }

  rename(from: string, to: string): void {
    const d = this.docs.get(from);
    if (!d) return;
    this.docs.delete(from);
    const name = baseName(to);
    Object.assign(d, { path: to, name, nameFold: lowerFold(foldBase(name).text), pathFold: lowerFold(foldBase(to).text) });
    this.docs.set(to, d);
  }

  /** Runs a query to completion. */
  run(query: string, opts: CoreQueryOptions = {}): SearchResult[] {
    const out: SearchResult[] = [];
    for (const chunk of this.query(query, { ...opts, sliceMs: Infinity })) if (chunk) out.push(...chunk);
    return out;
  }

  /**
   * Runs a query in steps. Yields null at a pause point (about every `sliceMs` of work), so a host can
   * take newer messages and drop this run, and yields results in final order, best first, in chunks:
   * a small first chunk so the first screen paints early, then larger ones.
   */
  *query(query: string, opts: CoreQueryOptions = {}): Generator<SearchResult[] | null, void> {
    const ast = parseQuery(query);
    if (!ast) return;
    const limit = opts.limit ?? 500;
    const cap = opts.maxMatchesPerFile ?? 50;
    const slice = opts.sliceMs ?? 8;
    const excluded = (opts.excluded ?? []).filter(Boolean);
    const q = this.compile(ast);
    const T = q.needles.length;
    const slots = new Map<QueryNode, number>();
    const fast = q.needles.length > 0 && this.indexable(ast, opts, slots);
    const scored = fast ? yield* this.fromIndex(ast, q, slots, excluded, slice) : yield* this.scan(ast, q, opts, excluded, slice);
    const sort = opts.sort ?? 'relevance';
    const avgLen = this.textDocs ? this.textChars / this.textDocs : 1;
    if (sort === 'relevance') {
      this.score(scored, q, this.docs.size, avgLen, opts);
      if (fast && T > 0) {
        // Proximity, phrase and exact-accent and exact-case evidence need the text: read it for the leaders only.
        scored.sort((a, b) => b.score - a.score);
        const rec = new Rec(T, SCORE_CAP);
        for (const s of scored.slice(0, RERANK)) {
          rec.reset();
          if (s.doc.text === null || !this.evaluate(ast, this.ctx(s.doc, opts, rec, q))) continue;
          const f = this.features(s.doc, rec, q, s.nameHit);
          s.prox = f.prox;
          s.accent = f.accent;
          s.case = f.case;
        }
        this.dropCopies();
        this.score(scored, q, this.docs.size, avgLen, opts);
      }
    }
    const byName = (a: Scored, b: Scored) => a.doc.path.localeCompare(b.doc.path);
    const cmp: Record<string, (a: Scored, b: Scored) => number> = {
      relevance: (a, b) => b.score - a.score || byName(a, b),
      'name-asc': (a, b) => a.doc.name.localeCompare(b.doc.name) || byName(a, b),
      'name-desc': (a, b) => b.doc.name.localeCompare(a.doc.name) || byName(b, a),
      'mtime-desc': (a, b) => b.doc.mtime - a.doc.mtime || byName(a, b),
      'mtime-asc': (a, b) => a.doc.mtime - b.doc.mtime || byName(a, b),
      'ctime-desc': (a, b) => b.doc.ctime - a.doc.ctime || byName(a, b),
      'ctime-asc': (a, b) => a.doc.ctime - b.doc.ctime || byName(a, b),
    };
    scored.sort(cmp[sort] ?? cmp.relevance);
    const kept = scored.length > limit ? scored.slice(0, limit) : scored;

    // Line context is built only for the files returned, a chunk at a time.
    const lineRec = new Rec(T, cap);
    try {
      for (let from = 0, size = FIRST_CHUNK; from < kept.length; from += size, size = CHUNK) {
        const part: SearchResult[] = [];
        for (const s of kept.slice(from, from + size)) {
          lineRec.reset();
          const ctx = this.ctx(s.doc, opts, lineRec, q);
          const ok = s.doc.text !== null && this.docs.get(s.doc.path) === s.doc && this.evaluate(ast, ctx);
          part.push({
            path: s.doc.path,
            score: sort === 'relevance' ? s.score : 0,
            nameMatch: s.nameHit,
            matches: ok ? this.matches(s.doc, lineRec.hits, cap, sort === 'relevance') : [],
          });
        }
        this.dropCopies();
        yield part;
      }
    } finally {
      this.dropCopies();
    }
  }

  private ctx(doc: Doc, opts: CoreQueryOptions, rec: Rec, q: Compiled): Ctx {
    return {
      doc, cs: !!opts.matchCase, exact: !!opts.matchAccents, target: 'default', start: 0, end: doc.text?.length ?? 0, values: [], rec, nameHit: { v: false }, q,
    };
  }

  private compile(ast: QueryNode): Compiled {
    const index = new Map<QueryNode, number>();
    const needles: (Needle | null)[] = [];
    const lens: number[] = [];
    const cache = new Map<string, Needle>();
    const needleOf = (v: string): Needle => {
      let n = cache.get(v);
      if (!n) {
        const base = foldBase(v).text;
        const exact = v.normalize('NFC');
        n = { base, fold: lowerFold(base), exact, exactLower: lowerSameLength(exact), accented: base !== v };
        cache.set(v, n);
      }
      return n;
    };
    const walk = (n: QueryNode, neg: boolean): void => {
      switch (n.type) {
        case 'and':
        case 'or':
          for (const c of n.children) walk(c, neg);
          break;
        case 'not':
          walk(n.child, true);
          break;
        case 'op':
          walk(n.child, neg);
          break;
        case 'term':
        case 'regex':
          if (neg) break;
          index.set(n, needles.length);
          needles.push(n.type === 'term' ? needleOf(n.value) : null);
          lens.push(n.type === 'term' ? Math.max(1, needleOf(n.value).fold.length) : 1);
          break;
      }
    };
    walk(ast, false);
    const words = ast.type === 'term' ? [ast] : ast.type === 'and' && ast.children.every((c) => c.type === 'term') ? ast.children : null;
    const plain = words ? words.map((w) => needleOf((w as { value: string }).value).fold).join(' ') : null;
    return { index, needles, lens, plain, needleOf };
  }

  // ---- scoring ----

  private fieldWeight(d: Doc, s: number): number {
    if (s < d.fmEnd) return W_PROP;
    const t = d.text!;
    if (isHeadingAt(t, t.lastIndexOf('\n', s - 1) + 1)) return W_HEADING;
    if (t.charCodeAt(s) === 35) return W_TAG;
    let j = s;
    const stop = Math.max(0, s - 64);
    while (j > stop && (isWord(t.charCodeAt(j - 1)) || t.charCodeAt(j - 1) === 47 || t.charCodeAt(j - 1) === 45)) j--;
    if (t.charCodeAt(j - 1) !== 35) return 1;
    const c = j >= 2 ? t.charCodeAt(j - 2) : 10;
    return c === 32 || c === 9 || c === 10 ? W_TAG : 1;
  }

  private exactAt(d: Doc, s: number, e: number, nd: Needle, cs: boolean): boolean {
    const o = unfold(d.text!, d.patch, s, e).normalize('NFC');
    return cs ? o === nd.exact : lowerSameLength(o) === nd.exactLower;
  }

  private features(d: Doc, rec: Rec, q: Compiled, nameHit: boolean): Scored {
    const T = q.needles.length;
    const body = new Float32Array(T);
    const perTerm = new Uint8Array(T);
    const pos: number[] = [];
    let exactAccent = 0;
    let exactCase = 0;
    const h = rec.hits;
    for (let k = 0; k < h.length; k += 3) {
      const s = h[k];
      const e = h[k + 1];
      const t = h[k + 2];
      body[t] += this.fieldWeight(d, s) * wordWeight(d.text!, s, e);
      const nd = q.needles[t];
      if (!nd) {
        exactAccent++;
        exactCase++;
      } else {
        if (unchanged(d.patch, s, e) ? !nd.accented : nd.accented && this.exactAt(d, s, e, nd, false)) exactAccent++;
        if (d.text!.startsWith(nd.base, s)) exactCase++;
      }
      if (perTerm[t] < 8) {
        perTerm[t]++;
        pos.push(s, t);
      }
    }
    const n = h.length / 3;
    return {
      doc: d, body, name: Float32Array.from(rec.name), prox: T > 1 ? proximity(pos, q.lens) : 0,
      accent: n ? exactAccent / n : 1, case: n ? exactCase / n : 1, nameHit, score: 0,
    };
  }

  /**
   * BM25F: each word's hits are weighted by field and by whole-word versus substring, normalized by note
   * length, saturated and weighted by rarity. Then a proximity and phrase bonus, an exact-title bonus,
   * exact-accent and exact-case tie-breakers and a mild boost for recently modified and recently opened notes.
   */
  private score(scored: Scored[], q: Compiled, total: number, avgLen: number, opts: CoreQueryOptions): void {
    const T = q.needles.length;
    const df = new Float64Array(T);
    for (const s of scored) for (let t = 0; t < T; t++) if (s.body[t] > 0 || s.name[t] > 0) df[t]++;
    const idf = Array.from(df, (n) => Math.log(1 + (total - n + 0.5) / (n + 0.5)));
    const idfSum = idf.reduce((a, b) => a + b, 0);
    const nowMs = opts.now ?? Date.now();
    const recent = new Map((opts.recentFiles ?? []).slice(0, 20).map((p, i) => [p, i]));
    for (const s of scored) {
      const d = s.doc;
      const norm = 1 - B + (B * (d.text?.length ?? 0)) / avgLen;
      let score = 0;
      for (let t = 0; t < T; t++) {
        const w = s.body[t] / norm + s.name[t];
        if (w > 0) score += (idf[t] * w * (K1 + 1)) / (w + K1);
      }
      if (s.prox > 0) score += 0.25 * idfSum * s.prox * (s.prox > 0.95 ? 2 : 1);
      if (q.plain !== null) {
        const dot = d.nameFold.lastIndexOf('.');
        if ((dot > 0 ? d.nameFold.slice(0, dot) : d.nameFold) === q.plain) score += idfSum;
      }
      let mult = (1 + 0.25 * s.accent) * (1 + 0.02 * s.case);
      const age = Math.max(0, nowMs - d.mtime) / 86_400_000;
      mult *= 1 + 0.08 * Math.exp(-age / 30);
      const r = recent.get(d.path);
      if (r !== undefined) mult *= 1 + 0.15 * (1 - r / 20);
      s.score = (score || 0.01) * mult;
    }
  }

  // ---- structure, computed lazily ----

  private lineStarts(d: Doc): Int32Array {
    if (d.lineStarts) return d.lineStarts;
    const t = d.text ?? '';
    const starts = [0];
    for (let i = t.indexOf('\n'); i >= 0; i = t.indexOf('\n', i + 1)) starts.push(i + 1);
    return (d.lineStarts = Int32Array.from(starts));
  }

  private cache(d: Doc): FileCache | null {
    if (d.cache !== undefined) return d.cache;
    const isNote = /\.(md|markdown)$/i.test(d.path);
    return (d.cache = d.text !== null && isNote ? parseMarkdown(d.text) : null);
  }

  private tags(d: Doc): string[] {
    if (d.tags) return d.tags;
    const c = this.cache(d);
    const out = new Set<string>();
    if (c) {
      for (const t of c.tags) out.add(lowerFold(t.tag.slice(1)));
      const raw = c.frontmatter?.tags;
      const items = typeof raw === 'string' ? raw.split(/[,\s]+/) : stringList(raw);
      for (const t of items) if (t.trim()) out.add(lowerFold(t.trim().replace(/^#/, '')));
    }
    return (d.tags = [...out]);
  }

  private scopes(d: Doc, op: string): [number, number][] {
    const text = d.text ?? '';
    if (op === 'line') {
      const ls = this.lineStarts(d);
      const out: [number, number][] = [];
      for (let i = 0; i < ls.length; i++) {
        let e = i + 1 < ls.length ? ls[i + 1] - 1 : text.length;
        if (e > ls[i] && text.charCodeAt(e - 1) === 13) e--;
        out.push([ls[i], e]);
      }
      return out;
    }
    const c = this.cache(d);
    if (!c) return op === 'block' || op === 'section' ? [[0, text.length]] : [];
    if (op === 'block') return c.sections.filter((s) => s.type !== 'yaml').map((s) => [s.pos.start, s.pos.end]);
    if (op === 'section') {
      const bounds = [c.frontmatterPos ? c.frontmatterPos.end : 0, ...c.headings.map((h) => h.pos.start), text.length];
      const out: [number, number][] = [];
      for (let i = 0; i + 1 < bounds.length; i++) if (bounds[i + 1] > bounds[i]) out.push([bounds[i], bounds[i + 1]]);
      return out;
    }
    const tasks = c.tasks.filter((t) => (op === 'task' ? true : op === 'task-todo' ? t.status === ' ' : t.status !== ' '));
    return tasks.map((t) => [t.pos.start, t.pos.end]);
  }

  // ---- evaluation ----

  private evaluate(n: QueryNode, ctx: Ctx): boolean {
    switch (n.type) {
      case 'and':
        for (const c of n.children) if (!this.evaluate(c, ctx)) return false;
        return true;
      case 'or': {
        let any = false;
        for (const c of n.children) {
          if (this.evaluate(c, ctx)) {
            any = true;
            if (!ctx.rec) break;
          }
        }
        return any;
      }
      case 'not':
        return !this.evaluate(n.child, { ...ctx, rec: null, nameHit: { v: false } });
      case 'term':
        return this.term(n, null, ctx);
      case 'regex':
        return this.term(n, n.source, ctx);
      case 'prop':
        return this.prop(n, ctx);
      case 'op':
        switch (n.op) {
          case 'file':
            return this.evaluate(n.child, { ...ctx, target: 'name' });
          case 'path':
            return this.evaluate(n.child, { ...ctx, target: 'path' });
          case 'content':
            return this.evaluate(n.child, { ...ctx, target: 'content' });
          case 'tag':
            return this.evaluate(n.child, { ...ctx, target: 'tag' });
          case 'match-case':
            return this.evaluate(n.child, { ...ctx, cs: true });
          case 'ignore-case':
            return this.evaluate(n.child, { ...ctx, cs: false });
          case 'match-accents':
            return this.evaluate(n.child, { ...ctx, exact: true });
          case 'ignore-accents':
            return this.evaluate(n.child, { ...ctx, exact: false });
          default:
            return this.scoped(n.op, n.child, ctx);
        }
    }
  }

  private scoped(op: string, child: QueryNode, ctx: Ctx): boolean {
    const d = ctx.doc;
    if (d.text === null) return false;
    const base: Ctx = { ...ctx, target: 'content' };
    if (!hasNegation(child) && !this.evaluate(child, { ...base, rec: null })) return false;
    let found = false;
    for (const [s, e] of this.scopes(d, op)) {
      if (s < ctx.start || e > ctx.end) continue;
      const mark = ctx.rec ? ctx.rec.hits.length : 0;
      if (this.evaluate(child, { ...base, start: s, end: e })) {
        found = true;
        if (!ctx.rec || ctx.rec.hits.length >= ctx.rec.cap * 3) break;
      } else if (ctx.rec) ctx.rec.hits.length = mark;
    }
    return found;
  }

  private regex(source: string, cs: boolean): RegExp {
    const key = (cs ? '1' : '0') + source;
    let re = this.regexCache.get(key);
    if (!re) {
      if (this.regexCache.size > 100) this.regexCache.clear();
      this.regexCache.set(key, (re = compileRegex(source, cs)));
    }
    re.lastIndex = 0;
    return re;
  }

  private record(ctx: Ctx, t: number, s: number, e: number): boolean {
    const rec = ctx.rec!;
    if (t < 0 || rec.counts[t] >= rec.cap) return false;
    rec.counts[t]++;
    rec.hits.push(s, e, t);
    return true;
  }

  /** Matches a word or regex against a short string such as a file name. Returns the hit offset or -1. */
  private find(hay: string, needle: string | null, source: string | null, cs: boolean): number {
    if (needle !== null) return hay.indexOf(needle);
    const re = this.regex(source!, cs);
    const m = re.exec(hay);
    return m ? m.index : -1;
  }

  private term(n: QueryNode & { type: 'term' | 'regex' }, source: string | null, ctx: Ctx): boolean {
    const d = ctx.doc;
    const nd = n.type === 'term' ? ctx.q.needleOf(n.value) : null;
    const exact = ctx.exact || (n.type === 'term' && n.phrase);
    const word = nd === null ? null : exact ? (ctx.cs ? nd.exact : nd.exactLower) : ctx.cs ? nd.base : nd.fold;
    const t = ctx.rec ? (ctx.q.index.get(n) ?? -1) : -1;
    // Regexes see the original name; words see it folded unless accents must match.
    const short = (s: string, folded: string): string =>
      source !== null ? s : exact ? (ctx.cs ? s : lowerSameLength(s)) : ctx.cs ? foldBase(s).text : folded;
    const nameW = (hay: string, at: number, w: number) => {
      if (t >= 0 && word !== null) ctx.rec!.name[t] = Math.max(ctx.rec!.name[t], w * wordWeight(hay, at, at + word.length));
      else if (t >= 0) ctx.rec!.name[t] = Math.max(ctx.rec!.name[t], w * 0.4);
    };
    switch (ctx.target) {
      case 'name':
      case 'path': {
        const hay = ctx.target === 'name' ? short(d.name, d.nameFold) : short(d.path, d.pathFold);
        const at = this.find(hay, word, source, ctx.cs);
        if (at < 0) return false;
        ctx.nameHit.v = true;
        nameW(hay, at, ctx.target === 'name' ? W_NAME : W_PATH);
        return true;
      }
      case 'value': {
        const w = nd === null ? null : ctx.cs ? nd.base : nd.fold;
        return ctx.values.some((v) => this.find(ctx.cs ? v : lowerFold(v), w, source, ctx.cs) >= 0);
      }
      case 'tag':
        return this.tag(nd, source, ctx, t);
      case 'content':
        return this.content(nd, exact, source, ctx, t);
      default: {
        const inContent = this.content(nd, exact, source, ctx, t);
        if (inContent && !ctx.rec) return true;
        const hay = short(d.name, d.nameFold);
        const at = this.find(hay, word, source, ctx.cs);
        if (at >= 0) {
          ctx.nameHit.v = true;
          nameW(hay, at, W_NAME);
        }
        let inAlias = false;
        if (d.aliases !== null && nd !== null && !exact) {
          const a = d.aliases.indexOf(nd.fold);
          if (a >= 0) {
            inAlias = true;
            nameW(d.aliases, a, W_ALIAS);
          }
        }
        return inContent || at >= 0 || inAlias;
      }
    }
  }

  private content(nd: Needle | null, exact: boolean, source: string | null, ctx: Ctx, t: number): boolean {
    const d = ctx.doc;
    if (d.text === null) return false;
    const { start, end } = ctx;
    if (nd !== null) {
      const needle = ctx.cs ? nd.base : nd.fold;
      if (!needle) return true;
      // Exact words are found in the folded text, then checked against the original at each hit.
      const verify = exact && (d.patch !== null || nd.accented);
      // A case-insensitive regex for the literal skips lowering the whole note, about twice as fast.
      const re = ctx.cs ? null : this.regex(escapeRegex(needle), false);
      const next = (from: number): number => {
        if (!re) return d.text!.indexOf(needle, from);
        re.lastIndex = from;
        return re.exec(d.text!)?.index ?? -1;
      };
      let found = false;
      for (let i = next(start); i >= 0 && i + needle.length <= end; i = next(i + needle.length)) {
        if (verify && !this.exactAt(d, i, i + needle.length, nd, ctx.cs)) continue;
        found = true;
        if (!ctx.rec || !this.record(ctx, t, i, i + needle.length)) break;
      }
      return found;
    }
    // Regexes run on the original text and are never folded.
    const orig = this.original(d);
    const re = this.regex(source!, ctx.cs);
    const oEnd = toOriginal(d.patch, end, true);
    re.lastIndex = toOriginal(d.patch, start);
    let found = false;
    for (let m = re.exec(orig); m && m.index < oEnd; m = re.exec(orig)) {
      const mEnd = m.index + m[0].length;
      if (m[0].length === 0) re.lastIndex++;
      if (mEnd > oEnd) continue;
      found = true;
      if (!ctx.rec) break;
      if (m[0].length && !this.record(ctx, t, toFolded(d.patch, m.index), toFolded(d.patch, mEnd, true))) break;
    }
    return found;
  }

  private tag(nd: Needle | null, source: string | null, ctx: Ctx, t: number): boolean {
    const d = ctx.doc;
    const tags = this.tags(d);
    let ok: boolean;
    const needle = nd === null ? null : nd.fold.replace(/^#/, '');
    if (needle !== null) ok = tags.some((x) => x === needle || x.startsWith(needle + '/'));
    else ok = tags.some((x) => this.regex(source!, false).test(x));
    if (ok && ctx.rec && needle !== null) {
      const c = this.cache(d);
      for (const tg of c?.tags ?? []) {
        const l = lowerFold(tg.tag.slice(1));
        if ((l === needle || l.startsWith(needle + '/')) && tg.pos.start >= ctx.start && tg.pos.end <= ctx.end) {
          if (!this.record(ctx, t, tg.pos.start, tg.pos.end)) break;
        }
      }
    }
    return ok;
  }

  private prop(n: Extract<QueryNode, { type: 'prop' }>, ctx: Ctx): boolean {
    const fm = this.cache(ctx.doc)?.frontmatter;
    if (!fm) return false;
    const want = lowerFold(foldBase(n.name).text);
    const key = Object.keys(fm).find((k) => lowerFold(k) === want);
    let v: unknown;
    if (key !== undefined) v = fm[key];
    else {
      // No top-level key: read the name as a dot path into nested properties (author.name).
      const at = resolvePath(fm, n.name);
      if (!at) return false;
      v = getPath(fm, n.name);
    }
    if (!n.value) return true;
    if (n.value.kind === 'null') return v === null || v === undefined;
    const values = stringList(v);
    if (n.value.kind === 'cmp') {
      const { op, num } = n.value;
      return values.some((s) => {
        const x = Number(s);
        if (s.trim() === '' || Number.isNaN(x)) return false;
        return op === '<' ? x < num : op === '>' ? x > num : op === '<=' ? x <= num : op === '>=' ? x >= num : x === num;
      });
    }
    return this.evaluate(n.value.query, { ...ctx, target: 'value', values, rec: null });
  }

  /**
   * One match per line, in original-text coordinates. With `byRelevance`, lines with more distinct words
   * and lines in headings, tags or properties come first; otherwise lines keep document order.
   */
  private matches(d: Doc, hits: number[], cap: number, byRelevance: boolean): SearchMatch[] {
    if (!hits.length || d.text === null) return [];
    const order = Array.from({ length: hits.length / 3 }, (_, i) => i).sort((a, b) => hits[a * 3] - hits[b * 3] || hits[b * 3 + 1] - hits[a * 3 + 1]);
    const text = d.text;
    const ls = this.lineStarts(d);
    const lines: { line: number; ranges: [number, number][]; terms: Set<number>; weight: number }[] = [];
    let lastEnd = -1;
    for (const k of order) {
      const s = hits[k * 3];
      const e = hits[k * 3 + 1];
      if (s < lastEnd) continue;
      lastEnd = e;
      let lo = 0;
      let hi = ls.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (ls[mid] <= s) lo = mid;
        else hi = mid - 1;
      }
      let cur = lines[lines.length - 1];
      if (!cur || cur.line !== lo) lines.push((cur = { line: lo, ranges: [], terms: new Set(), weight: 0 }));
      cur.ranges.push([s, e]);
      cur.terms.add(hits[k * 3 + 2]);
      cur.weight += this.fieldWeight(d, s) * wordWeight(text, s, e);
    }
    if (byRelevance) lines.sort((a, b) => b.terms.size - a.terms.size || b.weight - a.weight || a.line - b.line);
    const out: SearchMatch[] = [];
    for (const l of lines.slice(0, cap)) {
      const lineStart = ls[l.line];
      let lineEnd = l.line + 1 < ls.length ? ls[l.line + 1] - 1 : text.length;
      if (lineEnd > lineStart && text.charCodeAt(lineEnd - 1) === 13) lineEnd--;
      const oStart = toOriginal(d.patch, lineStart);
      const lineText = unfold(text, d.patch, lineStart, lineEnd);
      const ranges = l.ranges.map(([s, e]): [number, number] => [toOriginal(d.patch, s) - oStart, Math.min(lineText.length, toOriginal(d.patch, e, true) - oStart)]);
      const [fs, fe] = ranges[0];
      const ws = lineText.length > 240 ? Math.max(0, fs - 80) : 0;
      const we = lineText.length > 240 ? Math.min(lineText.length, Math.max(fe, fs) + 160) : lineText.length;
      const shown = ranges.filter(([s, e]) => s >= ws && e <= we).map(([s, e]): [number, number] => [s - ws, e - ws]);
      out.push({ line: l.line, start: fs - ws, end: Math.min(fe, we) - ws, text: lineText.slice(ws, we), offset: oStart + fs, ranges: shown });
    }
    return out;
  }
}
