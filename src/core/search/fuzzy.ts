import type { FuzzyMatch } from './types';

/** Subsequence fuzzy match tuned for file names and command names. Null when `query` does not match. */
export function fuzzyMatch(_query: string, _text: string): FuzzyMatch | null {
  throw new Error('not implemented');
}
