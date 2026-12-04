import type { PreparedFuzzy } from '@/core/search/fuzzy';

export type CandidateText = Pick<PreparedFuzzy, 'original' | 'lower'> & Partial<Pick<PreparedFuzzy, 'bonus'>>;

/** Full fuzzy scores per query, including aliases, paths and unresolved links. */
export const NOTE_SCORE_LIMIT = 600;

/** Cheap relevance estimate; the full matcher resolves the best alignment for shortlisted names. */
export function candidateScore(needle: string, text: CandidateText): number | null {
  let at = -1;
  let score = -text.lower.length * 0.05;
  const contiguous = text.lower.indexOf(needle);
  for (let i = 0; i < needle.length; i++) {
    const next = contiguous < 0 ? text.lower.indexOf(needle[i], at + 1) : contiguous + i;
    if (next < 0) return null;
    score += (text.bonus?.[next] ?? 0) + (i ? next === at + 1 ? 6 : -3 : next === 0 ? 25 : 0);
    at = next;
  }
  if (text.lower === needle) score += 60;
  return score;
}

/** Keeps a fixed shortlist without sorting every survivor of a broad query. */
export function shortlist<T>(limit: number, compare: (a: T, b: T) => number) {
  const heap: T[] = [];
  return {
    add(item: T) {
      if (heap.length < limit) {
        let i = heap.length;
        heap.push(item);
        while (i > 0) {
          const parent = (i - 1) >> 1;
          if (compare(heap[parent], item) >= 0) break;
          heap[i] = heap[parent];
          i = parent;
        }
        heap[i] = item;
      } else if (compare(item, heap[0]) < 0) {
        let i = 0;
        while (i * 2 + 1 < heap.length) {
          let child = i * 2 + 1;
          if (child + 1 < heap.length && compare(heap[child + 1], heap[child]) > 0) child++;
          if (compare(item, heap[child]) >= 0) break;
          heap[i] = heap[child];
          i = child;
        }
        heap[i] = item;
      }
    },
    worst: () => heap.length === limit ? heap[0] : undefined,
    items: () => heap.sort(compare),
  };
}
