import type { Quote } from './sidecar';

/** Text items as PDF.js returns them; marked-content entries have no `str`. */
export interface TextItemLike {
  str?: string;
  hasEOL?: boolean;
}

/**
 * A page's text as Tessera addresses it: the text items' strings in order, with a line break
 * after each item that ends a line. `starts[i]` is the offset of the i-th item that has a `str`,
 * which is also the i-th span of the PDF.js text layer. Annotation `chars` count in this text.
 */
export interface PageText {
  text: string;
  starts: number[];
}

export function buildPageText(items: readonly TextItemLike[]): PageText {
  let text = '';
  const starts: number[] = [];
  for (const item of items) {
    if (item.str === undefined) continue;
    starts.push(text.length);
    text += item.str;
    if (item.hasEOL) text += '\n';
  }
  return { text, starts };
}

export const QUOTE_CONTEXT = 32;

export function quoteAt(text: string, start: number, end: number, context = QUOTE_CONTEXT): Quote {
  return { exact: text.slice(start, end), prefix: text.slice(Math.max(0, start - context), start), suffix: text.slice(end, end + context) };
}

/**
 * Folded text for matching: lowercase (unless `matchCase`), accents removed, a hyphen at a line end
 * joined to the next line, and every whitespace run one space. `map[i]` is the offset in the
 * original text of folded character `i`; `map[folded.length]` is the original length.
 */
export interface Folded {
  text: string;
  map: number[];
}

export function foldText(text: string, matchCase = false): Folded {
  let out = '';
  const map: number[] = [];
  let i = 0;
  let space = false;
  while (i < text.length) {
    const ch = text[i];
    // "exam-\nple" reads as "example".
    if (ch === '-' && text[i + 1] === '\n' && /\p{L}/u.test(text[i - 1] ?? '') && /\p{L}/u.test(text[i + 2] ?? '')) {
      i += 2;
      continue;
    }
    if (/\s/.test(ch)) {
      if (!space && out.length) {
        out += ' ';
        map.push(i);
      }
      space = true;
      i++;
      continue;
    }
    space = false;
    let f = ch.normalize('NFD').replace(/\p{M}+/gu, '');
    if (!matchCase) f = f.toLowerCase();
    for (const c of f) {
      out += c;
      map.push(i);
    }
    i++;
  }
  map.push(text.length);
  return { text: out, map };
}

export interface FindOptions {
  matchCase?: boolean;
  wholeWord?: boolean;
}

/** Every match of `query` in `text` as `[start, end)` offsets in the original text. */
export function findAll(text: string | Folded, query: string, opts: FindOptions = {}): [number, number][] {
  const folded = typeof text === 'string' ? foldText(text, opts.matchCase) : text;
  const q = foldText(query, opts.matchCase).text.trim();
  if (!q) return [];
  const out: [number, number][] = [];
  const t = folded.text;
  const isWord = (c: string | undefined) => !!c && /[\p{L}\p{N}_]/u.test(c);
  let from = 0;
  for (;;) {
    const at = t.indexOf(q, from);
    if (at < 0) break;
    from = at + 1;
    if (opts.wholeWord && (isWord(t[at - 1]) || isWord(t[at + q.length]))) continue;
    const start = folded.map[at];
    // End after the last matched character, not at the start of the next folded one.
    const end = folded.map[at + q.length - 1] + 1;
    out.push([start, end]);
    from = at + q.length;
  }
  return out;
}

/** Length of the common suffix of `a` and `b`, compared on folded text. */
function commonSuffix(a: string, b: string): number {
  const x = foldText(a).text;
  const y = foldText(b).text;
  let n = 0;
  while (n < x.length && n < y.length && x[x.length - 1 - n] === y[y.length - 1 - n]) n++;
  return n;
}

function commonPrefix(a: string, b: string): number {
  const x = foldText(a).text;
  const y = foldText(b).text;
  let n = 0;
  while (n < x.length && n < y.length && x[n] === y[n]) n++;
  return n;
}

export interface QuoteHit {
  start: number;
  end: number;
  score: number;
}

/**
 * Finds `quote` in a page's text. A hit at `hint` whose text is still `exact` wins outright.
 * Otherwise every occurrence (folded, so spacing and hyphenation changes do not matter) is scored
 * by how much of the prefix and suffix match, minus a small penalty for distance from `hint`.
 */
export function locateQuote(text: string, quote: Quote, hint?: [number, number]): QuoteHit | null {
  if (!quote.exact.trim()) return null;
  if (hint && text.slice(hint[0], hint[1]) === quote.exact) return { start: hint[0], end: hint[1], score: Infinity };
  let best: QuoteHit | null = null;
  for (const [start, end] of findAll(text, quote.exact, { matchCase: true }).concat(findAll(text, quote.exact))) {
    const context = commonSuffix(text.slice(Math.max(0, start - quote.prefix.length - 8), start), quote.prefix) + commonPrefix(text.slice(end, end + quote.suffix.length + 8), quote.suffix);
    const distance = hint ? Math.abs(start - hint[0]) / Math.max(1, text.length) : 0;
    const score = context - distance * 4;
    if (!best || score > best.score) best = { start, end, score };
  }
  return best;
}

/** The pages to search when a quote is no longer on its page: the page, then outward up to `spread`. */
export function nearbyPages(page: number, numPages: number, spread = 3): number[] {
  const out = [page];
  for (let d = 1; d <= spread; d++) {
    if (page - d >= 1) out.push(page - d);
    if (page + d <= numPages) out.push(page + d);
  }
  return out.filter((p) => p >= 1 && p <= numPages);
}

/** Index of the text item holding offset `pos` (the last item starting at or before it). */
export function itemAt(starts: readonly number[], pos: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  if (hi < 0) return -1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= pos) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

type R = [number, number, number, number];

/**
 * Joins rectangles that sit on the same line and touch or overlap, so a highlight across many
 * text spans draws as one band per line. Input and output are `[x1, y1, x2, y2]` with y up.
 */
export function mergeLineRects(rects: readonly R[]): R[] {
  const sorted = rects.filter((r) => r[2] - r[0] > 0.1 && r[3] - r[1] > 0.1).map((r) => [...r] as R).sort((a, b) => b[3] - a[3] || a[0] - b[0]);
  const out: R[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    const h = Math.min(r[3] - r[1], last ? last[3] - last[1] : Infinity);
    const sameLine = last && Math.abs((last[1] + last[3]) / 2 - (r[1] + r[3]) / 2) < h * 0.5;
    if (last && sameLine && r[0] <= last[2] + h * 0.6) {
      last[0] = Math.min(last[0], r[0]);
      last[1] = Math.min(last[1], r[1]);
      last[2] = Math.max(last[2], r[2]);
      last[3] = Math.max(last[3], r[3]);
    } else out.push(r);
  }
  return out;
}
