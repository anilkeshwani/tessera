import type { SearchMatch, SearchResult, SearchSort } from '@/core/search/types';

export const SORT_LABELS: Record<SearchSort, string> = {
  relevance: 'Relevance',
  'name-asc': 'File name (A to Z)',
  'name-desc': 'File name (Z to A)',
  'mtime-desc': 'Modified time (new to old)',
  'mtime-asc': 'Modified time (old to new)',
  'ctime-desc': 'Created time (new to old)',
  'ctime-asc': 'Created time (old to new)',
};

export const SEARCH_SORTS = Object.keys(SORT_LABELS) as SearchSort[];

/** Short names for the sort button in the results bar. */
export const SORT_SHORT: Record<SearchSort, string> = {
  relevance: 'Relevance',
  'name-asc': 'Name A-Z',
  'name-desc': 'Name Z-A',
  'mtime-desc': 'Modified',
  'mtime-asc': 'Modified, old first',
  'ctime-desc': 'Created',
  'ctime-asc': 'Created, old first',
};

/** The engine prefixes regular expression errors that V8 already prefixes; show the message once. */
export function cleanSearchError(message: string): string {
  return message.replace(/^(Invalid regular expression: )(?:Invalid regular expression: )/, '$1');
}

export interface OperatorHint {
  token: string;
  description: string;
  /** Text inserted in place of the partial token. */
  insert?: string;
}

export const OPERATOR_HINTS: OperatorHint[] = [
  { token: 'path:', description: 'Match the path of the file' },
  { token: 'file:', description: 'Match the file name' },
  { token: 'tag:', description: 'Search for a tag', insert: 'tag:#' },
  { token: 'line:', description: 'Words on the same line', insert: 'line:()' },
  { token: 'section:', description: 'Words in the same section', insert: 'section:()' },
  { token: 'block:', description: 'Words in the same block', insert: 'block:()' },
  { token: 'content:', description: 'Match the content of the file' },
  { token: 'match-case:', description: 'Case-sensitive match' },
  { token: 'ignore-case:', description: 'Case-insensitive match' },
  { token: 'match-accents:', description: 'Accents must match: résumé but not resume' },
  { token: 'ignore-accents:', description: 'Ignore accents, the default for words' },
  { token: 'task:', description: 'Search in tasks', insert: 'task:()' },
  { token: 'task-todo:', description: 'Search in open tasks', insert: 'task-todo:()' },
  { token: 'task-done:', description: 'Search in completed tasks', insert: 'task-done:()' },
  { token: '[property]', description: 'Match a property', insert: '[]' },
];

/** The word being typed at `caret`, for operator completion. */
export function currentToken(query: string, caret: number): { start: number; end: number; text: string } {
  let start = caret;
  while (start > 0 && !/[\s()]/.test(query[start - 1])) start--;
  return { start, end: caret, text: query.slice(start, caret) };
}

/** Hints whose token starts with what the user typed, never when the token already has an argument. */
export function hintsFor(query: string, caret: number): OperatorHint[] {
  const tok = currentToken(query, caret);
  const t = tok.text.replace(/^-/, '').toLowerCase();
  if (tok.text.includes(':') || tok.text.includes('"')) return [];
  if (!t) return OPERATOR_HINTS;
  return OPERATOR_HINTS.filter((h) => h.token.toLowerCase().startsWith(t) && h.token.toLowerCase() !== t);
}

export function applyHint(query: string, caret: number, hint: OperatorHint): { query: string; caret: number } {
  const tok = currentToken(query, caret);
  const neg = tok.text.startsWith('-') ? '-' : '';
  const ins = neg + (hint.insert ?? hint.token);
  const next = query.slice(0, tok.start) + ins + query.slice(tok.end);
  // Place the caret inside "()" or "[]" when the hint added a pair.
  const inside = /[)\]]$/.test(ins) ? ins.length - 1 : ins.length;
  return { query: next, caret: tok.start + inside };
}

/** Moves `query` to the front of the history, drops duplicates and caps the length. */
export function pushHistory(history: string[], query: string, max = 20): string[] {
  const q = query.trim();
  if (!q) return history;
  return [q, ...history.filter((h) => h !== q)].slice(0, max);
}

export interface TrimmedLine {
  text: string;
  start: number;
  end: number;
}

/** Shortens a match line so the hit stays visible near the left edge. */
export function trimAroundHit(text: string, start: number, end: number, lead = 28): TrimmedLine {
  const from = Math.max(0, start - lead);
  if (from === 0) return { text, start, end };
  const cut = '…' + text.slice(from);
  return { text: cut, start: start - from + 1, end: end - from + 1 };
}

/** Highlight ranges of a match after `trimAroundHit` cut the line. */
export function trimmedRanges(m: SearchMatch, t: TrimmedLine): [number, number][] {
  const shift = t.start - m.start;
  return (m.ranges ?? [[m.start, m.end]]).map(([s, e]): [number, number] => [s + shift, e + shift]).filter(([s]) => s >= 0);
}

/** Matching lines shown per file before a "more" row; the engine puts the best lines first in relevance order. */
export const LINES_SHOWN = 3;

export type SearchRow =
  | { kind: 'file'; key: string; result: SearchResult; collapsed: boolean; matchCount: number }
  | { kind: 'match'; key: string; result: SearchResult; match: SearchMatch; index: number }
  | { kind: 'more'; key: string; result: SearchResult; hidden: number };

/**
 * Flattens results into virtual-list rows. Collapsed files keep only their header. With `perFile`, a file
 * shows that many lines and a row counting the rest, unless it is in `expanded`.
 */
export function buildRows(
  results: SearchResult[], collapsedFiles: ReadonlySet<string>, collapseAll: boolean, perFile = Infinity, expanded: ReadonlySet<string> = new Set(),
): SearchRow[] {
  const rows: SearchRow[] = [];
  for (const r of results) {
    const collapsed = collapseAll ? !collapsedFiles.has(r.path) : collapsedFiles.has(r.path);
    rows.push({ kind: 'file', key: `f:${r.path}`, result: r, collapsed, matchCount: r.matches.length });
    if (collapsed) continue;
    const shown = expanded.has(r.path) ? r.matches.length : Math.min(perFile, r.matches.length);
    for (let i = 0; i < shown; i++) rows.push({ kind: 'match', key: `m:${r.path}:${r.matches[i].offset}:${i}`, result: r, match: r.matches[i], index: i });
    if (shown < r.matches.length) rows.push({ kind: 'more', key: `x:${r.path}`, result: r, hidden: r.matches.length - shown });
  }
  return rows;
}

export function totalMatches(results: SearchResult[]): number {
  let n = 0;
  for (const r of results) n += r.matches.length;
  return n;
}

/** Plain-text export: a heading link per file followed by its matching lines. */
export function resultsToText(results: SearchResult[]): string {
  const out: string[] = [];
  for (const r of results) {
    out.push(`## ${r.path.replace(/\.md$/i, '')}`);
    for (const m of r.matches) out.push(`- ${m.text.trim()}`);
    out.push('');
  }
  return out.join('\n').trimEnd();
}

/** Offsets for a heights array, for variable-height virtualization. `offsets[i]` is the top of row i. */
export function rowOffsets(heights: number[]): number[] {
  const offsets = new Array<number>(heights.length + 1);
  offsets[0] = 0;
  for (let i = 0; i < heights.length; i++) offsets[i + 1] = offsets[i] + heights[i];
  return offsets;
}

/** Index of the row containing `y` (binary search over offsets). */
export function rowAt(offsets: number[], y: number): number {
  let lo = 0;
  let hi = offsets.length - 2;
  if (hi < 0) return 0;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (offsets[mid] <= y) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}
