import { describe, expect, it } from 'vitest';
import { parseMarkdown } from '@/core/metadata/parse';
import { SearchCore } from '@/core/search/core';
import { toStructure } from '@/core/search/structure';

const NOTES: Record<string, string> = {
  'a.md': '---\ntags: [Projekt, café]\nauthor: José\nrating: 7\n---\n# Straße … ﬁne\n\nCafé #café and #area/work here.\n\n## Größe\n- [ ] tâche ß one\n- [x] done ß two\n\nPlain paragraph with lorem.',
  'b.md': 'Æsir … #project/alpha intro\n\n```\n#notatag in code\n```\n\n# Heading\n- [ ] lorem task\n\nlorem ipsum',
  'c.md': 'no structure at all, just lorem',
};

const QUERIES = [
  'tag:projekt', 'tag:#cafe', 'tag:café', 'tag:area', 'tag:project', 'tag:notatag', 'tag:/^are/', '[author:jose]', '[author:José]',
  '[rating:>5]', '[tags:projekt]', 'section:lorem', 'section:(fine cafe)', 'block:cafe', 'task:ss', 'task-todo:tache', 'task-done:two',
  'tag:cafe lorem', 'line:(cafe area)',
];

function core(withStructure: false | 'current' | 'stale'): SearchCore {
  const c = new SearchCore();
  c.set(Object.entries(NOTES).map(([path, text], i) => ({ path, mtime: 10 + i, ctime: 1, text })));
  if (withStructure) {
    c.setStructure(
      Object.entries(NOTES).map(([path, text], i) => ({
        path,
        mtime: withStructure === 'current' ? 10 + i : 9 + i,
        // A stale structure describes other text; it must not be used.
        structure: toStructure(parseMarkdown(withStructure === 'current' ? text : '#stale tag\n- [ ] stale')),
      })),
    );
  }
  return c;
}

describe('search structure from the metadata cache', () => {
  it('answers structured queries as parsing the note in the worker does, across accent folds that change offsets', () => {
    const parsed = core(false);
    const fed = core('current');
    for (const q of QUERIES) expect(fed.run(q, { now: 0 }), q).toEqual(parsed.run(q, { now: 0 }));
    expect(fed.run('tag:cafe', { now: 0 })[0].matches[0].text).toBe('Café #café and #area/work here.');
  });

  it('ignores a structure stamped with another mtime', () => {
    const parsed = core(false);
    const stale = core('stale');
    for (const q of [...QUERIES, 'tag:stale']) expect(stale.run(q, { now: 0 }), q).toEqual(parsed.run(q, { now: 0 }));
  });

  it('matches nested property paths with or without accents', () => {
    const c = new SearchCore();
    c.set([{ path: 'n.md', mtime: 1, ctime: 1, text: '---\nauteur:\n  prénom: José\n  Âge: 40\n---\nbody' }]);
    for (const q of ['[auteur.prenom]', '[auteur.prénom]', '[auteur.prenom:jose]', '[auteur.prénom:josé]', '[auteur.age:40]', '[auteur.Âge]']) {
      expect(c.run(q).map((r) => r.path), q).toEqual(['n.md']);
    }
    expect(c.run('[auteur.nom]')).toEqual([]);
  });

  it('drops the structure when the note text changes', () => {
    const c = core('current');
    c.set([{ path: 'c.md', mtime: 99, ctime: 1, text: 'now #fresh' }]);
    expect(c.run('tag:fresh', { now: 0 }).map((r) => r.path)).toEqual(['c.md']);
  });
});
