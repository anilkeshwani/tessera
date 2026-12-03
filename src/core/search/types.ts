export interface SearchMatch {
  /** Zero-based line number. */
  line: number;
  /** Offsets of the hit within `text`. */
  start: number;
  end: number;
  /** The matching line, trimmed to a reasonable context window around the hit. */
  text: string;
  /** Absolute character offset of the hit in the file. */
  offset: number;
}

export interface SearchResult {
  path: string;
  score: number;
  /** True when the query matched the file name or path. */
  nameMatch: boolean;
  matches: SearchMatch[];
}

export type SearchSort = 'relevance' | 'name-asc' | 'name-desc' | 'mtime-desc' | 'mtime-asc' | 'ctime-desc' | 'ctime-asc';

export interface SearchOptions {
  matchCase?: boolean;
  sort?: SearchSort;
  /** Maximum number of files returned. Default 500. */
  limit?: number;
  /** Maximum matches kept per file. Default 50. */
  maxMatchesPerFile?: number;
}

export interface SearchEngine {
  /**
   * Full-text search with the query language documented in docs/VAULT_FORMAT_REFERENCE.md:
   * words (AND), "quoted phrases", OR, -negation, (groups), /regex/, and the operators
   * file:, path:, content:, tag:, line:, block:, section:, task:, task-todo:, task-done:,
   * match-case:, ignore-case: and [property] / [property:value].
   * A newer call supersedes an older one that is still running; the older promise resolves to [].
   */
  search(query: string, options?: SearchOptions): Promise<SearchResult[]>;
  /** Returns a description of a syntax error in the query, or null when it parses. */
  validate(query: string): string | null;
}

export interface FuzzyMatch {
  score: number;
  /** Index pairs [start, end) of matched character runs, for highlighting. */
  ranges: [number, number][];
}
