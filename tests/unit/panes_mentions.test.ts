import { describe, expect, it } from 'vitest';
import { applyReplacements, buildNameIndex, findMentions, findNameMentions, lineContext, maskedRanges, relocate } from '@/features/panes/backlinks/mentions';

describe('findMentions', () => {
  it('finds whole words case-insensitively', () => {
    const m = findMentions('Atlas is big. The atlas, an ATLAS. Atlases differ.', ['Atlas']);
    expect(m.map((x) => x.matched)).toEqual(['Atlas', 'atlas', 'ATLAS']);
    expect(m[0].line).toBe(0);
  });

  it('respects match case', () => {
    expect(findMentions('Atlas atlas', ['Atlas'], { matchCase: true })).toHaveLength(1);
  });

  it('skips links, code, urls, tags and frontmatter', () => {
    const text = [
      '---', 'title: Atlas', '---',
      'See [[Atlas]] and [Atlas](Atlas.md) and `Atlas` and https://atlas.example/Atlas and #atlas',
      '```', 'Atlas', '```',
      'Plain Atlas here.',
    ].join('\n');
    const m = findMentions(text, ['Atlas']);
    expect(m).toHaveLength(1);
    expect(m[0].line).toBe(7);
  });

  it('prefers the longest name', () => {
    const m = findMentions('Project Atlas and Project', ['Project', 'Project Atlas']);
    expect(m.map((x) => x.matched)).toEqual(['Project Atlas', 'Project']);
  });

  it('escapes regex characters in names', () => {
    expect(findMentions('use C++ today', ['C++'])).toHaveLength(1);
    expect(findMentions('a (b) c', ['(b)'])).toHaveLength(1);
    expect(findMentions('x.y and xzy', ['x.y'])).toHaveLength(1);
  });

  it('handles unicode word boundaries', () => {
    expect(findMentions('café cafés', ['café'])).toHaveLength(1);
  });

  it('keeps an unclosed fence masked to the end', () => {
    expect(findMentions('a\n```\nAtlas', ['Atlas'])).toHaveLength(0);
  });
});

describe('maskedRanges', () => {
  it('merges overlapping ranges', () => {
    const r = maskedRanges('[[a]] `b` [[c]]');
    expect(r.length).toBe(3);
  });
});

describe('name index scan', () => {
  const idx = buildNameIndex([
    { name: 'Atlas', path: 'Atlas.md' },
    { name: 'Project Atlas', path: 'Projects/Project Atlas.md' },
    { name: 'No', path: 'No.md' },
    { name: 'Note-taking', path: 'Note-taking.md' },
    { name: 'Atlas', path: 'Other/Atlas.md' },
  ]);

  it('matches multi-word names before their parts and skips short names', () => {
    const m = findNameMentions('We use Project Atlas and Atlas. No way.', idx);
    expect(m.map((x) => x.matched)).toEqual(['Project Atlas', 'Atlas']);
    expect(m[1].paths).toEqual(['Atlas.md', 'Other/Atlas.md']);
  });

  it('matches hyphenated names and skips masked text', () => {
    const m = findNameMentions('Note-taking is [[Atlas]] and `Atlas`', idx);
    expect(m.map((x) => x.matched)).toEqual(['Note-taking']);
  });

  it('excludes the note itself', () => {
    const m = findNameMentions('Atlas', idx, { exclude: new Set(['Atlas.md', 'Other/Atlas.md']) });
    expect(m).toHaveLength(0);
  });

  it('does not join words across punctuation or newlines', () => {
    expect(findNameMentions('Project\nAtlas', idx).map((x) => x.matched)).toEqual(['Atlas']);
    expect(findNameMentions('Project, Atlas', idx).map((x) => x.matched)).toEqual(['Atlas']);
  });
});

describe('replacements', () => {
  it('applies from the end', () => {
    const text = 'Atlas and Atlas';
    const m = findMentions(text, ['Atlas']);
    const out = applyReplacements(text, m.map((x) => ({ start: x.start, end: x.end, text: '[[Atlas]]' })));
    expect(out).toBe('[[Atlas]] and [[Atlas]]');
  });

  it('relocates a mention after the file shifted', () => {
    expect(relocate('xx Atlas', 'Atlas', 0)).toEqual({ start: 3, end: 8 });
    expect(relocate('Atlases', 'Atlas', 0)).toBeNull();
    expect(relocate('Atlas', 'Atlas', 0)).toEqual({ start: 0, end: 5 });
  });

  it('builds trimmed line context', () => {
    const c = lineContext('one\nsome Atlas text\nthree', 9, 14);
    expect(c).toEqual({ before: 'some ', hit: 'Atlas', after: ' text' });
    const long = `${'a '.repeat(100)}Atlas${' b'.repeat(100)}`;
    const s = long.indexOf('Atlas');
    const l = lineContext(long, s, s + 5, 10);
    expect(l.before.startsWith('…')).toBe(true);
    expect(l.after.endsWith('…')).toBe(true);
  });
});

describe('findMentions ignoring accents', () => {
  it('finds a name written without or with different accents and maps offsets to the original', () => {
    const text = 'Notes on the Résumé and the resume. Straße vs STRASSE.';
    const m = findMentions(text, ['Resume'], { ignoreAccents: true });
    expect(m.map((x) => x.matched)).toEqual(['Résumé', 'resume']);
    expect(text.slice(m[0].start, m[0].end)).toBe('Résumé');
    expect(findMentions(text, ['Strasse'], { ignoreAccents: true }).map((x) => x.matched)).toEqual(['Straße', 'STRASSE']);
    expect(findMentions(text, ['Résumé'], { ignoreAccents: true })).toHaveLength(2);
  });

  it('stays exact without the option', () => {
    expect(findMentions('Résumé resume', ['Resume'])).toHaveLength(1);
  });
});
