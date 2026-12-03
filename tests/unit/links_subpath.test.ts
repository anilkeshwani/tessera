import { describe, expect, it } from 'vitest';
import { formatLink, linkPathSpan, parseLinktext, resolveSubpath, stripHeadingForLink } from '@/core/links';
import { parseMarkdown } from '@/core/metadata/parse';

describe('parseLinktext', () => {
  it('splits at the first hash', () => {
    expect(parseLinktext('Note#H1#H2')).toEqual({ path: 'Note', subpath: '#H1#H2' });
    expect(parseLinktext('#^id')).toEqual({ path: '', subpath: '#^id' });
    expect(parseLinktext('Folder/Note')).toEqual({ path: 'Folder/Note', subpath: '' });
  });
});

describe('resolveSubpath', () => {
  const text = ['# Intro', 'p', '## Setup: step 1', 'a ^blk', '', '### Deep', 'd', '## Other', 'o', '# Next', 'n'].join('\n');
  const cache = parseMarkdown(text);
  const slice = (sub: string) => {
    const r = resolveSubpath(cache, sub);
    return r ? text.slice(r.pos.start, r.pos.end) : null;
  };

  it('matches headings case-insensitively and ignoring punctuation', () => {
    expect(slice('#setup step 1')).toBe('## Setup: step 1\na ^blk\n\n### Deep\nd');
    expect(slice('#SETUP: STEP 1')).toBe('## Setup: step 1\na ^blk\n\n### Deep\nd');
  });

  it('follows nested heading paths', () => {
    expect(slice('#Intro#Other')).toBe('## Other\no');
    expect(slice('#Intro#Deep')).toBe('### Deep\nd');
    expect(slice('#Next#Deep')).toBeNull();
    expect(slice('#Next')).toBe('# Next\nn');
  });

  it('finds blocks case-insensitively', () => {
    expect(resolveSubpath(cache, '#^BLK')?.type).toBe('block');
    expect(slice('#^blk')).toBe('a ^blk');
    expect(slice('#^none')).toBeNull();
  });
});

describe('link helpers', () => {
  it('strips link-breaking characters from headings', () => {
    expect(stripHeadingForLink('A: b | c [x] #d ^e')).toBe('A b c x d e');
  });

  it('formats links', () => {
    const wiki = { useWikilinks: true, newLinkFormat: 'shortest' as const };
    expect(formatLink('f/My note.md', 'x.md', wiki, true, 'H')).toBe('[[My note#H]]');
    expect(formatLink('f/My note.md', 'x.md', wiki, false)).toBe('[[f/My note]]');
    expect(formatLink('f/a.png', 'f/x.md', { useWikilinks: false, newLinkFormat: 'relative' }, true)).toBe('[a.png](a.png)');
  });

  it('finds the path span inside link text', () => {
    const span = (o: string, md: boolean) => {
      const s = linkPathSpan(o, md)!;
      return o.slice(s.start, s.end);
    };
    expect(span('![[a b#h|x]]', false)).toBe('a b');
    expect(span('[[a\\|x]]', false)).toBe('a');
    expect(span('[t [n]](a%20b.md#h "title")', true)).toBe('a%20b.md');
    expect(span('[t](<a b.md#h>)', true)).toBe('a b.md');
    expect(span('[t](f(1).md)', true)).toBe('f(1).md');
  });
});
