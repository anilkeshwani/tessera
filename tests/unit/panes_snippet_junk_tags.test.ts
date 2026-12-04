import { describe, expect, test } from 'vitest';
import { cleanSearchError } from '@/features/panes/search/searchLogic';
import { contextOf, plainText, plainWithMap, snippetOf, sourceSnippet } from '@/features/panes/shared/snippet';
import { isJunkTag } from '@/features/panes/tags/tagLogic';

describe('plain text snippets', () => {
  test('strips list markers, wikilinks and emphasis', () => {
    expect(plainText('- [ ] see [[Note|the note]] and **bold** `code`')).toBe('see the note and bold code');
    expect(plainText('## Heading [text](http://x.y)')).toBe('Heading text');
  });

  test('maps offsets of the source onto the plain text', () => {
    const { text, map } = plainWithMap('a **bold** word');
    const at = 'a **bold** '.length;
    expect(text).toBe('a bold word');
    expect(text.slice(map[at], map[at] + 4)).toBe('word');
  });

  test('centers on the hit and adds ellipses on both cut sides', () => {
    const line = `${'lead '.repeat(30)}NEEDLE ${'tail '.repeat(60)}`;
    const i = line.indexOf('NEEDLE');
    const s = snippetOf(line, [[i, i + 6]], 20, 30);
    expect(s.hit).toBe('NEEDLE');
    expect(s.pre.startsWith('…')).toBe(true);
    expect(s.pre.length).toBeLessThanOrEqual(22);
    expect(s.post.endsWith('…')).toBe(true);
  });

  test('keeps a short line whole, and lists later hits in the post text', () => {
    const s = snippetOf('one two one', [[0, 3], [8, 11]]);
    expect(s).toMatchObject({ pre: '', hit: 'one', post: ' two one', ranges: [[5, 8]] });
  });

  test('contextOf returns the pieces around a link', () => {
    expect(contextOf('see [[Hub]] now', 4, 11)).toEqual({ before: 'see ', hit: 'Hub', after: ' now' });
  });

  test('maps resolved display titles without changing aliases or source offsets', () => {
    const line = 'See [[Record 02]] beside [[Record 02|the alias]].';
    const title = (path: string, _subpath: string, alias?: string) => path === 'Record 02' && alias === undefined ? 'Lantern observations' : undefined;
    expect(contextOf(line, 4, 17, 70, 120, title)).toEqual({ before: 'See ', hit: 'Lantern observations', after: ' beside the alias.' });
    expect(plainText(line, title)).toBe('See Lantern observations beside the alias.');
    expect(plainText(line)).toBe('See Record 02 beside the alias.');
  });

  test('preserves spaces and tabs at both match boundaries', () => {
    const line = 'The \t tide\t  pool';
    const at = line.indexOf('tide');
    for (const snippet of [sourceSnippet(line, at, at + 4), snippetOf(line, [[at, at + 4]])]) {
      expect(snippet).toMatchObject({ pre: 'The \t ', hit: 'tide', post: '\t  pool' });
    }
  });
});

describe('cleanSearchError', () => {
  test('drops a doubled regular expression prefix', () => {
    expect(cleanSearchError('Invalid regular expression: Invalid regular expression: /(/: x')).toBe('Invalid regular expression: /(/: x');
    expect(cleanSearchError('Unexpected token')).toBe('Unexpected token');
  });
});

describe('isJunkTag', () => {
  test('flags numbers, dashes and color codes', () => {
    for (const t of ['#2024', '#1-2', '#123/4', '#fff000', '#a1b2c3', '#1a2']) expect(isJunkTag(t)).toBe(true);
  });
  test('keeps words, including ones made of hex letters', () => {
    for (const t of ['#work', '#project/2024', '#face', '#bad', '#area']) expect(isJunkTag(t)).toBe(false);
  });
});

describe('snippet footnote references', () => {
  test('drops a reference no hit touches and keeps one that contains the hit', async () => {
    const { concordanceOf, snippetOf } = await import('@/features/panes/shared/snippet');
    const line = 'Text [^citation] after';
    const at = line.indexOf('citation');
    expect(concordanceOf(line, [[at, at + 8]])).toMatchObject({ pre: 'Text [^', hit: 'citation', post: '] after' });
    const other = line.indexOf('after');
    expect(concordanceOf(line, [[other, other + 5]]).pre).toBe('Text  ');
    expect(snippetOf(line, [[at, at + 8]], 48, 120, true).hit).toBe('citation');
  });
});
