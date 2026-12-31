/** One matching line. Offsets are in the original text, so accent-folded hits cover the accented characters. */
export interface SearchMatch {
  /** Zero-based line number. */
  line: number;
  /** Offsets of the first hit within `text`. */
  start: number;
  end: number;
  /** The matching line, trimmed to a reasonable context window around the hit. */
  text: string;
  /** Absolute character offset of the first hit in the file. */
  offset: number;
  /** Every hit on the line as [start, end) offsets within `text`, in order. */
  ranges?: [number, number][];
}

export interface SearchResult {
  path: string;
  score: number;
  /** True when the query matched the file name or path. */
  nameMatch: boolean;
  matches: SearchMatch[];
}

export type SearchSort = 'relevance' | 'name-asc' | 'name-desc' | 'mtime-desc' | 'mtime-asc' | 'ctime-desc' | 'ctime-asc';

export interface SearchSkipped {
  path: string;
  reason: 'line-length' | 'budget';
}

export interface SearchOptions {
  matchCase?: boolean;
  /** Match accents exactly: "resume" no longer finds "résumé". Quoted phrases and match-accents: always do. */
  matchAccents?: boolean;
  /** Recently opened paths, most recent first; they get a mild boost in relevance order. */
  recentFiles?: string[];
  /**
   * Called with the results ready so far, best first, as they stream in; the last call has them all.
   * Lines are sorted by relevance within each file when `sort` is relevance.
   */
  onResults?: (results: SearchResult[]) => void;
  /** Notes left out because a regular expression exceeded a search limit. */
  onSkipped?: (files: SearchSkipped[]) => void;
  sort?: SearchSort;
  /** Maximum number of files returned. Default 500. */
  limit?: number;
  /** Maximum matching lines kept per file. Default 50. */
  maxMatchesPerFile?: number;
}

export interface SearchEngine {
  /**
   * Full-text search with the query language documented in docs/VAULT_FORMAT_REFERENCE.md:
   * words (AND), "quoted phrases", OR, -negation, (groups), /regex/, and the operators
   * file:, path:, content:, tag:, line:, block:, section:, task:, task-todo:, task-done:,
   * match-case:, ignore-case:, match-accents:, ignore-accents: and [property] / [property:value].
   * Words match without regard to case or accents; regular expressions are never folded.
   * The default sort is relevance (BM25 over file name, aliases, headings, tags, properties and body).
   * A newer call supersedes an older one that is still running; the older promise resolves to [].
   */
  search(query: string, options?: SearchOptions): Promise<SearchResult[]>;
  /**
   * The same search for callers other than the search UI (the agent's tools): it waits for the index
   * to finish loading, runs after any query of `search` and neither supersedes one nor is superseded.
   * Optional for older implementations.
   */
  searchBackground?(query: string, options?: Omit<SearchOptions, 'onResults' | 'onSkipped'>): Promise<SearchResult[]>;
  /** Returns a description of a syntax error in the query, or null when it parses. */
  validate(query: string): string | null;
}

export interface FuzzyMatch {
  score: number;
  /** Index pairs [start, end) of matched character runs, for highlighting. */
  ranges: [number, number][];
}
