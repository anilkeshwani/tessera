import { parseMarkdown } from '../metadata/parse';
import type { FileCache } from '../metadata/types';
import { hasNegation, parseQuery, type QueryNode } from './query';
import type { SearchMatch, SearchOptions, SearchResult } from './types';

/** One file known to the search index. Text is present for notes and canvases only. */
interface Doc {
  path: string;
  name: string;
  lowerPath: string;
  lowerName: string;
  mtime: number;
  ctime: number;
  text: string | null;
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

export interface CoreQueryOptions extends SearchOptions {
  /** Path prefixes to leave out. */
  excluded?: string[];
}

type Target = 'default' | 'content' | 'name' | 'path' | 'tag' | 'value';

interface Ctx {
  doc: Doc;
  cs: boolean;
  target: Target;
  start: number;
  end: number;
  values: string[];
  hits: [number, number][] | null;
  cap: number;
  nameHit: { v: boolean };
}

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

/** The full-text index and query evaluator. Runs inside the search worker, or on the main thread as a fallback. */
export class SearchCore {
  private docs = new Map<string, Doc>();
  private regexCache = new Map<string, RegExp>();
  // The lowercase text of the doc being evaluated. Only the original is stored, which halves the
  // index; lowering one doc per query costs about 1 ms per MB of text.
  private lowerFor: Doc | null = null;
  private lowerText = '';

  private lower(d: Doc): string | null {
    if (d.text === null) return null;
    if (this.lowerFor !== d) {
      this.lowerText = lowerSameLength(d.text);
      this.lowerFor = d;
    }
    return this.lowerText;
  }

  get size(): number {
    return this.docs.size;
  }

  clear(): void {
    this.docs.clear();
  }

  set(items: DocInput[]): void {
    for (const it of items) {
      let d = this.docs.get(it.path);
      if (!d) {
        const name = baseName(it.path);
        d = {
          path: it.path, name, lowerPath: lowerSameLength(it.path), lowerName: lowerSameLength(name),
          mtime: it.mtime, ctime: it.ctime, text: null,
        };
        this.docs.set(it.path, d);
      }
      d.mtime = it.mtime || d.mtime;
      d.ctime = it.ctime || d.ctime;
      if (it.text !== undefined) {
        d.text = it.text;
        d.lineStarts = undefined;
        d.cache = undefined;
        d.tags = undefined;
      }
    }
  }

  delete(paths: string[]): void {
    for (const p of paths) this.docs.delete(p);
  }

  rename(from: string, to: string): void {
    const d = this.docs.get(from);
    if (!d) return;
    this.docs.delete(from);
    const name = baseName(to);
    Object.assign(d, { path: to, name, lowerPath: lowerSameLength(to), lowerName: lowerSameLength(name) });
    this.docs.set(to, d);
  }

  run(query: string, opts: CoreQueryOptions = {}): SearchResult[] {
    const ast = parseQuery(query);
    if (!ast) return [];
    const limit = opts.limit ?? 500;
    const cap = opts.maxMatchesPerFile ?? 50;
    const excluded = (opts.excluded ?? []).filter(Boolean);
    const out: SearchResult[] = [];
    const hitsOf = new Map<SearchResult, [number, number][]>();
    try {
      for (const doc of this.docs.values()) {
        if (excluded.length && excluded.some((p) => doc.path.startsWith(p))) continue;
        const hits: [number, number][] = [];
        const ctx: Ctx = {
          doc, cs: !!opts.matchCase, target: 'default', start: 0, end: doc.text?.length ?? 0, values: [], hits, cap, nameHit: { v: false },
        };
        if (!this.evaluate(ast, ctx)) continue;
        const r: SearchResult = { path: doc.path, score: (ctx.nameHit.v ? 20 : 0) + Math.min(hits.length, cap), nameMatch: ctx.nameHit.v, matches: [] };
        hitsOf.set(r, hits);
        out.push(r);
      }
    } finally {
      // Drop the last lowered text so no copy outlives the query, and none goes stale after set().
      this.lowerFor = null;
      this.lowerText = '';
    }
    const sort = opts.sort ?? 'relevance';
    const byName = (a: SearchResult, b: SearchResult) => a.path.localeCompare(b.path);
    const doc = (r: SearchResult) => this.docs.get(r.path)!;
    const cmp: Record<string, (a: SearchResult, b: SearchResult) => number> = {
      relevance: (a, b) => b.score - a.score || byName(a, b),
      'name-asc': (a, b) => baseName(a.path).localeCompare(baseName(b.path)) || byName(a, b),
      'name-desc': (a, b) => baseName(b.path).localeCompare(baseName(a.path)) || byName(b, a),
      'mtime-desc': (a, b) => doc(b).mtime - doc(a).mtime || byName(a, b),
      'mtime-asc': (a, b) => doc(a).mtime - doc(b).mtime || byName(a, b),
      'ctime-desc': (a, b) => doc(b).ctime - doc(a).ctime || byName(a, b),
      'ctime-asc': (a, b) => doc(a).ctime - doc(b).ctime || byName(a, b),
    };
    out.sort(cmp[sort] ?? cmp.relevance);
    const kept = out.length > limit ? out.slice(0, limit) : out;
    // Line context is built only for the files returned.
    for (const r of kept) r.matches = this.matches(this.docs.get(r.path)!, hitsOf.get(r)!, cap);
    return kept;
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
      for (const t of c.tags) out.add(t.tag.slice(1).toLowerCase());
      const raw = c.frontmatter?.tags;
      const items = typeof raw === 'string' ? raw.split(/[,\s]+/) : stringList(raw);
      for (const t of items) if (t.trim()) out.add(t.trim().replace(/^#/, '').toLowerCase());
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
            if (!ctx.hits) break;
          }
        }
        return any;
      }
      case 'not':
        return !this.evaluate(n.child, { ...ctx, hits: null, nameHit: { v: false } });
      case 'term':
        return this.term(n.value, null, ctx);
      case 'regex':
        return this.term(null, n.source, ctx);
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
          default:
            return this.scoped(n.op, n.child, ctx);
        }
    }
  }

  private scoped(op: string, child: QueryNode, ctx: Ctx): boolean {
    const d = ctx.doc;
    if (d.text === null) return false;
    const base: Ctx = { ...ctx, target: 'content' };
    if (!hasNegation(child) && !this.evaluate(child, { ...base, hits: null })) return false;
    let found = false;
    for (const [s, e] of this.scopes(d, op)) {
      if (s < ctx.start || e > ctx.end) continue;
      const tmp: [number, number][] | null = ctx.hits ? [] : null;
      if (this.evaluate(child, { ...base, start: s, end: e, hits: tmp })) {
        found = true;
        if (!ctx.hits) break;
        for (const h of tmp!) ctx.hits.push(h);
        if (ctx.hits.length >= ctx.cap) break;
      }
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

  private test(hay: string, word: string | null, source: string | null, cs: boolean): boolean {
    if (word !== null) return hay.includes(word);
    return this.regex(source!, cs).test(hay);
  }

  private term(value: string | null, source: string | null, ctx: Ctx): boolean {
    const d = ctx.doc;
    const word = value === null ? null : ctx.cs ? value : lowerSameLength(value);
    switch (ctx.target) {
      case 'name':
      case 'path': {
        const hay = ctx.target === 'name' ? (ctx.cs ? d.name : d.lowerName) : ctx.cs ? d.path : d.lowerPath;
        const ok = this.test(hay, word, source, ctx.cs);
        if (ok) ctx.nameHit.v = true;
        return ok;
      }
      case 'value':
        return ctx.values.some((v) => this.test(ctx.cs ? v : lowerSameLength(v), word, source, ctx.cs));
      case 'tag':
        return this.tag(word, source, ctx);
      case 'content':
        return this.content(word, source, ctx);
      default: {
        const inContent = this.content(word, source, ctx);
        if (inContent && !ctx.hits) return true;
        const inName = this.test(ctx.cs ? d.name : d.lowerName, word, source, ctx.cs);
        if (inName) ctx.nameHit.v = true;
        return inContent || inName;
      }
    }
  }

  private content(word: string | null, source: string | null, ctx: Ctx): boolean {
    const d = ctx.doc;
    const hay = ctx.cs ? d.text : this.lower(d);
    if (hay === null) return false;
    const { start, end, hits } = ctx;
    if (word !== null) {
      if (!word) return true;
      let i = hay.indexOf(word, start);
      if (i < 0 || i + word.length > end) return false;
      if (hits) {
        let n = 0;
        do {
          hits.push([i, i + word.length]);
          i = hay.indexOf(word, i + word.length);
        } while (++n < ctx.cap && i >= 0 && i + word.length <= end);
      }
      return true;
    }
    const re = this.regex(source!, ctx.cs);
    re.lastIndex = start;
    let found = false;
    let n = 0;
    for (let m = re.exec(hay); m && m.index < end; m = re.exec(hay)) {
      const mEnd = m.index + m[0].length;
      if (m[0].length === 0) re.lastIndex++;
      if (mEnd > end) continue;
      found = true;
      if (!hits) break;
      if (m[0].length) hits.push([m.index, mEnd]);
      if (++n >= ctx.cap) break;
    }
    return found;
  }

  private tag(word: string | null, source: string | null, ctx: Ctx): boolean {
    const d = ctx.doc;
    const tags = this.tags(d);
    let ok: boolean;
    const needle = word === null ? null : word.replace(/^#/, '').toLowerCase();
    if (needle !== null) ok = tags.some((t) => t === needle || t.startsWith(needle + '/'));
    else ok = tags.some((t) => this.regex(source!, false).test(t));
    if (ok && ctx.hits && needle !== null) {
      const c = this.cache(d);
      for (const t of c?.tags ?? []) {
        const l = t.tag.slice(1).toLowerCase();
        if ((l === needle || l.startsWith(needle + '/')) && t.pos.start >= ctx.start && t.pos.end <= ctx.end) ctx.hits.push([t.pos.start, t.pos.end]);
      }
    }
    return ok;
  }

  private prop(n: Extract<QueryNode, { type: 'prop' }>, ctx: Ctx): boolean {
    const fm = this.cache(ctx.doc)?.frontmatter;
    if (!fm) return false;
    const want = n.name.toLowerCase();
    const key = Object.keys(fm).find((k) => k.toLowerCase() === want);
    if (key === undefined) return false;
    const v = fm[key];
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
    return this.evaluate(n.value.query, { ...ctx, target: 'value', values, hits: null });
  }

  private matches(d: Doc, hits: [number, number][], cap: number): SearchMatch[] {
    if (!hits.length || d.text === null) return [];
    hits.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
    const text = d.text;
    const ls = this.lineStarts(d);
    const out: SearchMatch[] = [];
    let lastEnd = -1;
    for (const [s, e] of hits) {
      if (s < lastEnd) continue;
      lastEnd = e;
      let lo = 0;
      let hi = ls.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (ls[mid] <= s) lo = mid;
        else hi = mid - 1;
      }
      const lineStart = ls[lo];
      let lineEnd = lo + 1 < ls.length ? ls[lo + 1] - 1 : text.length;
      if (lineEnd > lineStart && text.charCodeAt(lineEnd - 1) === 13) lineEnd--;
      const ws = lineEnd - lineStart > 240 ? Math.max(lineStart, s - 80) : lineStart;
      const we = lineEnd - lineStart > 240 ? Math.min(lineEnd, Math.max(e, s) + 160) : lineEnd;
      const hitEnd = Math.min(e, we);
      out.push({ line: lo, start: s - ws, end: hitEnd - ws, text: text.slice(ws, we), offset: s });
      if (out.length >= cap) break;
    }
    return out;
  }
}
