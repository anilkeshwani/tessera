import type { App } from '@/core/app';
import { isMarkdown, stem } from '@/core/path';
import type { TextCache } from '../shared/common';
import { nextTick } from '../shared/common';
import { applyReplacements, findMentions, relocate, type Mention } from './mentions';

export interface UnlinkedFile {
  path: string;
  mentions: Mention[];
}

/** Names a note answers to: its file name and its frontmatter aliases. */
export function namesOf(app: App, path: string): string[] {
  return [...new Set([stem(path), ...app.metadata.aliases(path)].map((n) => n.trim()).filter((n) => n.length > 0))];
}

/** A search term that matches any name as an exact phrase. */
export function phraseQuery(names: string[]): string {
  return names.map((n) => `"${n.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`).join(' OR ');
}

const PLAIN_WORD = /^[\p{L}\p{N}_][\p{L}\p{N}_'\u2019]*$/u;

/**
 * Candidate query that ignores accents: each name becomes its words (all must appear), names are
 * alternatives. Quoted phrases always match accents exactly, so only words that would parse as
 * operators or punctuation get quotes.
 */
export function wordsQuery(names: string[]): string {
  const word = (w: string) => (PLAIN_WORD.test(w) && !/^(?:OR|AND)$/.test(w) ? w : `"${w.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`);
  return names.map((n) => `(${n.split(/\s+/).filter(Boolean).map(word).join(' ')})`).join(' OR ');
}

/**
 * Notes that mention `target` by name or alias without linking to it. The search worker narrows
 * the candidates, so the main thread only scans the files that contain the phrase.
 */
export async function findUnlinkedMentions(
  app: App,
  texts: TextCache,
  target: string,
  cancelled: () => boolean,
  limit = 300,
): Promise<UnlinkedFile[]> {
  const names = namesOf(app, target);
  if (!names.length) return [];
  const query = wordsQuery(names);
  const hits = await app.search.search(app.search.validate(query) ? phraseQuery(names) : query, { limit, maxMatchesPerFile: 1 });
  const out: UnlinkedFile[] = [];
  let n = 0;
  for (const r of hits) {
    if (cancelled()) return out;
    if (r.path === target || !isMarkdown(r.path)) continue;
    const mentions = findMentions(await texts.read(r.path), names, { ignoreAccents: true });
    if (mentions.length) out.push({ path: r.path, mentions });
    if (++n % 12 === 0) await nextTick();
  }
  return out;
}

/** Wraps mentions in links inside `source`. Returns how many were linked. */
export async function linkMentions(app: App, source: string, target: string, mentions: Mention[]): Promise<number> {
  const targetStem = stem(target);
  let linked = 0;
  await app.vault.process(source, (text) => {
    const reps = [];
    const taken: [number, number][] = [];
    for (const m of mentions) {
      const r = relocate(text, m.matched, m.start);
      if (!r || taken.some(([s, e]) => r.start < e && r.end > s)) continue;
      taken.push([r.start, r.end]);
      const alias = m.matched === targetStem ? undefined : m.matched;
      reps.push({ start: r.start, end: r.end, text: app.metadata.generateLink(target, source, '', alias) });
    }
    linked = reps.length;
    return reps.length ? applyReplacements(text, reps) : text;
  });
  return linked;
}

/** One row of the flattened unlinked list: a file heading, or one of its mentions. */
export type UnlinkedRow = { kind: 'file'; f: UnlinkedFile } | { kind: 'ref'; f: UnlinkedFile; m: Mention; last: boolean };

/**
 * Flattens files into list rows. Row objects are reused per file and mention, since the virtual
 * list keys row DOM by item identity.
 */
export function flattenUnlinked(files: UnlinkedFile[], cache: WeakMap<object, UnlinkedRow> = new WeakMap()): UnlinkedRow[] {
  const out: UnlinkedRow[] = [];
  for (const f of files) {
    let head = cache.get(f);
    if (!head) cache.set(f, (head = { kind: 'file', f }));
    out.push(head);
    f.mentions.forEach((m, i) => {
      let row = cache.get(m);
      if (!row || row.f !== f || (row.kind === 'ref' && row.last !== (i === f.mentions.length - 1))) cache.set(m, (row = { kind: 'ref', f, m, last: i === f.mentions.length - 1 }));
      out.push(row);
    });
  }
  return out;
}

/** Row heights in px; `mentionsList.css` renders rows at exactly these heights. */
export function unlinkedRowHeight(row: UnlinkedRow, mobile: boolean, more: boolean): number {
  if (row.kind === 'file') return mobile ? 40 : 26;
  const base = mobile ? 56 : 44;
  return (more ? base + 34 : base) + (row.last ? 6 : 0);
}
