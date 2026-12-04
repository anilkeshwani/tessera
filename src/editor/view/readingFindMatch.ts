import { foldBase, lowerFold, toOriginal } from '@/core/search/fold';

/** Stops counting here, as the editor's find panel does. */
export const MAX_MATCHES = 9999;

export interface TextMatch {
  from: number;
  to: number;
}

/** Text prepared once for repeated queries: accents always folded, case folded unless matching case. */
export interface FoldedText {
  text: string;
  toOriginal(pos: number, end: boolean): number;
}

export function foldForFind(s: string, caseSensitive: boolean): FoldedText {
  const f = foldBase(s);
  const p = f.patch;
  return { text: caseSensitive ? f.text : lowerFold(f.text), toOriginal: (pos, end) => toOriginal(p, pos, end) };
}

export function foldQuery(q: string, caseSensitive: boolean): string {
  return foldForFind(q, caseSensitive).text;
}

/** Non-overlapping matches of `query` (already folded) in `hay`, as offsets into the original text. */
export function findMatches(hay: FoldedText, query: string, max = MAX_MATCHES): TextMatch[] {
  const out: TextMatch[] = [];
  if (!query) return out;
  for (let i = hay.text.indexOf(query); i >= 0 && out.length < max; i = hay.text.indexOf(query, i + query.length)) {
    out.push({ from: hay.toOriginal(i, false), to: hay.toOriginal(i + query.length, true) });
  }
  return out;
}

/** Offsets where each zero-based line starts. */
export function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  return starts;
}

/** Zero-based line holding offset `pos`. */
export function lineAt(starts: readonly number[], pos: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= pos) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** First index in sorted `lines` whose value is at least `line`. */
export function firstAtOrAfter(lines: readonly number[], line: number): number {
  let lo = 0;
  let hi = lines.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid] < line) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Moves `index` by `dir` through `total` matches, wrapping at both ends. */
export function step(index: number, total: number, dir: 1 | -1): number {
  if (total <= 0) return -1;
  if (index < 0) return dir > 0 ? 0 : total - 1;
  return (index + dir + total) % total;
}

/** First line after a leading frontmatter block, or 0 when there is none. */
export function bodyStartLine(text: string): number {
  if (!/^---\r?\n/.test(text)) return 0;
  const lines = text.split('\n', 2000);
  for (let k = 1; k < lines.length; k++) {
    const t = lines[k].replace(/\r$/, '').trimEnd();
    if (t === '---' || t === '...') return k + 1;
  }
  return 0;
}

export function countLabel(query: string, index: number, total: number): string {
  if (!query) return '';
  if (!total) return 'No results';
  return `${index + 1} of ${total >= MAX_MATCHES ? `${MAX_MATCHES}+` : total}`;
}
