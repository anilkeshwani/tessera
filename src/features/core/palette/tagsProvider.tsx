import type { App } from '@/core/app';
import { fuzzyMatchPrepared, prepareFuzzy, prepareFuzzyQuery } from '@/core/search/fuzzy';
import { foldBase, lowerFold } from '@/core/search/fold';
import { SuggestRow } from '../suggestRows';
import type { PaletteProvider } from './types';

interface TagItem {
  tag: string;
  count: number;
  ranges?: [number, number][];
}

/** Candidates that get a full fuzzy score per keystroke. The rest only pass the cheap subsequence test. */
export const TAG_SCORE_LIMIT = 300;

/** Whether `needle` appears in `text` as a subsequence, the necessary condition for a fuzzy match. */
export function isSubsequence(needle: string, text: string): boolean {
  let at = 0;
  for (let i = 0; i < text.length && at < needle.length; i++) if (text.charCodeAt(i) === needle.charCodeAt(at)) at++;
  return at === needle.length;
}

/**
 * Tags of the vault from the metadata index, most used first. Choosing one searches for it.
 * A keystroke runs a cheap subsequence test over the previous keystroke's survivors (typing more
 * characters can only remove matches) and scores at most `TAG_SCORE_LIMIT` of them, contiguous matches first, then by count.
 */
export function createTagsProvider(app: App): PaletteProvider<TagItem> {
  const all: TagItem[] = [...app.metadata.tagCounts()]
    .map(([tag, count]) => ({ tag: tag.replace(/^#/, ''), count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  const lower = all.map((t) => lowerFold(foldBase(t.tag).text));
  let narrowed: { query: string; indexes: number[] } | null = null;

  return {
    query(q0) {
      const q = q0.trim().replace(/^#/, '');
      if (!q) {
        narrowed = null;
        return { sections: [{ id: 'tags', items: all.slice(0, TAG_SCORE_LIMIT) }], matches: all.length, total: all.length };
      }
      const pq = prepareFuzzyQuery(q);
      const needle = pq.lower;
      const prev = narrowed && needle.startsWith(narrowed.query) ? narrowed.indexes : null;
      const passed: number[] = [];
      const pool = prev ?? all.keys();
      for (const i of pool) if (isSubsequence(needle, lower[i])) passed.push(i);
      narrowed = { query: needle, indexes: passed };
      // Contiguous matches are the likeliest to rank first, so they use the scoring budget before looser subsequences.
      const ordered = [...passed.filter((i) => lower[i].includes(needle)), ...passed.filter((i) => !lower[i].includes(needle))];
      const scored: (TagItem & { score: number })[] = [];
      for (const i of ordered) {
        if (scored.length >= TAG_SCORE_LIMIT) break;
        const m = fuzzyMatchPrepared(pq, prepareFuzzy(all[i].tag));
        if (m) scored.push({ ...all[i], ranges: m.ranges, score: m.score });
      }
      scored.sort((a, b) => b.score - a.score || b.count - a.count);
      return { sections: [{ id: 'tags', items: scored }], matches: passed.length, total: all.length };
    },
    render: (it) => <SuggestRow icon="hash" title={it.tag} ranges={it.ranges} aside={<span class="sg-badge">{it.count === 1 ? '1 note' : `${it.count} notes`}</span>} />,
    choose(it) {
      window.dispatchEvent(new CustomEvent('tessera:search', { detail: { query: `tag:${it.tag}` } }));
      app.workspace.revealPane('search');
    },
    emptyText: 'No tags in this vault',
    noun: 'tags',
    hints: [{ key: '↵', label: 'search' }],
  };
}
