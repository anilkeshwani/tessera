import { describe, expect, it } from 'vitest';
import { SearchCore } from '@/core/search/core';
import { createSearchHost, type SearchReply } from '@/core/search/host';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 0, 1);

function core(files: Record<string, string | [string, number]>): SearchCore {
  const c = new SearchCore();
  c.set(Object.entries(files).map(([path, v]) => {
    const [text, age] = typeof v === 'string' ? [v, 400] : v;
    return { path, mtime: NOW - age * DAY, ctime: NOW - age * DAY, text };
  }));
  return c;
}

const filler = 'Some unrelated words about the weather and the sea. '.repeat(4);
const FIXTURE = {
  'Projects/Garden plan.md': `# Garden plan\n${filler}\nTomatoes and basil.`,
  'Notes/Random.md': `${filler}\nI should plan the garden someday, the garden is big.`,
  'Notes/Gardening tips.md': `${filler}\nWater early in the day.`,
  'Daily/2024-01-01.md': `${filler}\nThe gardenia smells nice. A plan.`,
  'Notes/Compost.md': `${filler}\nNothing here.`,
  'A.md': `# Compost heap\n${filler}`,
  'B.md': `${filler}\ncompost is mentioned in the body only`,
  'C.md': `${filler}\ngreen trees. ${filler} An apple fell.`,
  'D.md': `${filler}\nA green apple fell. ${filler}`,
  'E.md': `${filler}\nMy résumé is here.`,
  'F.md': `${filler}\nMy resume is here.`,
  'G.md': `${filler}\nDie Straße hier.`,
};

const paths = (c: SearchCore, q: string, opts = {}) => c.run(q, { now: NOW, ...opts }).map((r) => r.path);

describe('relevance ranking', () => {
  it('puts file-name matches first, whole words before prefixes', () => {
    const c = core(FIXTURE);
    expect(paths(c, 'garden plan')[0]).toBe('Projects/Garden plan.md');
    const garden = paths(c, 'garden');
    expect(garden.slice(0, 2)).toEqual(['Projects/Garden plan.md', 'Notes/Gardening tips.md']);
    expect(garden.indexOf('Notes/Random.md')).toBeLessThan(garden.indexOf('Daily/2024-01-01.md'));
  });

  it('weights headings above body text and the exact title above both', () => {
    const c = core(FIXTURE);
    const r = paths(c, 'compost');
    expect(r[0]).toBe('Notes/Compost.md');
    expect(r.indexOf('A.md')).toBeLessThan(r.indexOf('B.md'));
  });

  it('rewards words that appear close together', () => {
    const c = core(FIXTURE);
    const r = paths(c, 'green apple');
    expect(r.indexOf('D.md')).toBeLessThan(r.indexOf('C.md'));
  });

  it('ignores accents but ranks the exact-accent match first', () => {
    const c = core(FIXTURE);
    expect(paths(c, 'résumé').slice(0, 2)).toEqual(['E.md', 'F.md']);
    expect(paths(c, 'resume').slice(0, 2)).toEqual(['F.md', 'E.md']);
    expect(paths(c, 'strasse')).toEqual(['G.md']);
  });

  it('keeps exact matching for quotes, match-accents: and the option, and never folds regexes', () => {
    const c = core(FIXTURE);
    expect(paths(c, 'match-accents:résumé')).toEqual(['E.md']);
    expect(paths(c, '"resume"')).toEqual(['F.md']);
    expect(paths(c, '"résumé is"')).toEqual(['E.md']);
    expect(paths(c, 'resume', { matchAccents: true })).toEqual(['F.md']);
    expect(paths(c, 'ignore-accents:resume', { matchAccents: true }).sort()).toEqual(['E.md', 'F.md']);
    expect(paths(c, '/résumé/')).toEqual(['E.md']);
    expect(paths(c, '/resume/')).toEqual(['F.md']);
  });

  it('highlights the original characters of a folded hit', () => {
    const c = core(FIXTURE);
    const [g] = c.run('strasse');
    const m = g.matches[0];
    expect(m.text.slice(m.start, m.end)).toBe('Straße');
    expect(FIXTURE['G.md'].slice(m.offset, m.offset + 6)).toBe('Straße');
    const [e] = c.run('resume', { now: NOW, matchAccents: false }).filter((r) => r.path === 'E.md');
    expect(e.matches[0].text.slice(e.matches[0].start, e.matches[0].end)).toBe('résumé');
  });

  it('boosts recently modified and recently opened notes on ties', () => {
    const c = core({ 'old.md': ['same words here', 300], 'new.md': ['same words here', 1], 'mid.md': ['same words here', 300] });
    expect(paths(c, 'words')[0]).toBe('new.md');
    expect(paths(c, 'words', { recentFiles: ['mid.md'] })[0]).toBe('mid.md');
  });

  it('keeps the other sorts', () => {
    const c = core(FIXTURE);
    const byName = paths(c, 'garden', { sort: 'name-asc' });
    expect(byName).toEqual([...byName].sort((a, b) => a.split('/').pop()!.localeCompare(b.split('/').pop()!)));
  });

  it('lists the best lines of a file first', () => {
    const c = core({ 'n.md': 'apple pie\nnothing\na green apple tree\ngreen grass' });
    const [r] = c.run('green apple');
    expect(r.matches.map((m) => m.line)).toEqual([2, 0, 3]);
    const [byLine] = c.run('green apple', { sort: 'name-asc' });
    expect(byLine.matches.map((m) => m.line)).toEqual([0, 2, 3]);
  });

  it('answers the same files from the index as from a text scan', () => {
    const c = core(FIXTURE);
    // A phrase forces the text scan; the same single word answers from the index.
    for (const w of ['garden', 'the', 'apple', 'résumé', 'e', 'here']) {
      expect(paths(c, w, { sort: 'name-asc' })).toEqual(paths(c, `ignore-accents:(${w} OR ${w})`, { sort: 'name-asc' }));
    }
  });

  it('streams a small first chunk, then the rest', () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 120; i++) files[`n${i}.md`] = `word ${i}`;
    const chunks = [...core(files).query('word', { sliceMs: Infinity })].filter(Boolean).map((c) => c!.length);
    expect(chunks).toEqual([30, 90]);
  });

  it('follows edits, deletes and renames through the index', () => {
    const c = core({ 'a.md': 'alpha beta', 'b.md': 'gamma' });
    c.set([{ path: 'a.md', mtime: 1, ctime: 1, text: 'delta only' }]);
    expect(paths(c, 'alpha')).toEqual([]);
    expect(paths(c, 'delta')).toEqual(['a.md']);
    c.delete(['b.md']);
    expect(paths(c, 'gamma')).toEqual([]);
    c.rename('a.md', 'z.md');
    expect(paths(c, 'delta')).toEqual(['z.md']);
    for (let i = 0; i < 3000; i++) c.set([{ path: 'z.md', mtime: 1, ctime: 1, text: `delta ${i}` }]);
    expect(paths(c, 'delta')).toEqual(['z.md']);
    expect(paths(c, '2999')).toEqual(['z.md']);
  });
});

describe('search host', () => {
  function bigCore(): SearchCore {
    const c = new SearchCore();
    c.set(Array.from({ length: 3000 }, (_, i) => ({ path: `n${i}.md`, mtime: i, ctime: i, text: `lorem ipsum ${i} dolor sit amet `.repeat(20) })));
    return c;
  }
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('cancels a superseded query between slices', async () => {
    const replies: SearchReply[] = [];
    const c = bigCore();
    const steps = c.query.bind(c);
    let paused!: () => void;
    const pausedOnce = new Promise<void>((r) => (paused = r));
    c.query = function* (q, o) {
      for (const v of steps(q, o)) {
        if (v === null) paused();
        yield v;
      }
    };
    const host = createSearchHost((r) => replies.push(r), c);
    // A phrase runs the text scan; sliceMs 0 pauses after every few notes.
    host({ type: 'query', id: 1, query: '"dolor sit"', options: { sliceMs: 0 } });
    await pausedOnce;
    expect(replies).toEqual([]);
    host({ type: 'query', id: 2, query: 'lorem', options: {} });
    for (let i = 0; i < 200 && !replies.some((r) => r.id === 2 && r.done); i++) await wait(5);
    const one = replies.filter((r) => r.id === 1);
    expect(one.at(-1)!.done).toBe(true);
    expect(one.flatMap((r) => r.results)).toEqual([]);
    const two = replies.filter((r) => r.id === 2);
    expect(two.flatMap((r) => r.results).length).toBe(500);
    expect(two[0].results.length).toBe(30);
  });

  it('drops a query replaced before it started', async () => {
    const replies: SearchReply[] = [];
    const host = createSearchHost((r) => replies.push(r), bigCore());
    host({ type: 'query', id: 1, query: 'lorem', options: {} });
    host({ type: 'query', id: 2, query: 'ipsum', options: {} });
    for (let i = 0; i < 200 && !replies.some((r) => r.id === 2 && r.done); i++) await wait(5);
    expect(replies.filter((r) => r.id === 1)).toEqual([{ id: 1, results: [], done: true }]);
  });
});
