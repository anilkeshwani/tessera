import type { FuzzyMatch } from '@/core/search/types';
import { fuzzyMatch as coreFuzzy } from '@/core/search/fuzzy';

let useLocal = false;

/**
 * Fuzzy match through the core implementation, falling back to a local subsequence matcher
 * when the core one throws (it may still be a stub).
 */
export function fuzzy(query: string, text: string): FuzzyMatch | null {
  if (!useLocal) {
    try {
      return coreFuzzy(query, text);
    } catch {
      useLocal = true;
    }
  }
  return localFuzzy(query, text);
}

const BOUNDARY = /[\s\-_/.()[\]]/;

/** Greedy subsequence match that rewards word starts and consecutive runs. */
export function localFuzzy(query: string, text: string): FuzzyMatch | null {
  const q = query.toLowerCase().replace(/\s+/g, '');
  if (!q) return { score: 0, ranges: [] };
  const t = text.toLowerCase();
  // Prefer a contiguous substring hit; it is what people expect when they type a word.
  const sub = t.indexOf(q);
  if (sub >= 0) {
    const atStart = sub === 0 || BOUNDARY.test(t[sub - 1]);
    return { score: 1000 - sub - t.length * 0.5 + (atStart ? 200 : 0), ranges: [[sub, sub + q.length]] };
  }
  const ranges: [number, number][] = [];
  let score = 0;
  let ti = 0;
  let prev = -2;
  for (let qi = 0; qi < q.length; qi++) {
    const c = q[qi];
    let found = -1;
    // Look for the char at a word boundary first, then anywhere.
    for (let j = ti; j < t.length; j++) {
      if (t[j] === c && (j === 0 || BOUNDARY.test(t[j - 1]) || j === prev + 1)) {
        found = j;
        break;
      }
    }
    if (found < 0) found = t.indexOf(c, ti);
    if (found < 0) return null;
    if (found === prev + 1 && ranges.length) {
      ranges[ranges.length - 1][1] = found + 1;
      score += 15;
    } else {
      ranges.push([found, found + 1]);
      score += found === 0 || BOUNDARY.test(t[found - 1]) ? 10 : 1;
      score -= Math.min(found - ti, 10);
    }
    prev = found;
    ti = found + 1;
  }
  return { score: score - t.length * 0.2, ranges };
}
