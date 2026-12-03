import { describe, expect, it } from 'vitest';
import { rebaseRelativeLinks } from '@/features/workflow/composer/composerLogic';
import { splitSlides } from '@/features/workflow/slides/splitSlides';

describe('splitSlides setext headings', () => {
  it('keeps a setext heading on one slide', () => {
    expect(splitSlides('Title\n---\nbody\n\n---\n\nNext')).toEqual(['Title\n---\nbody', 'Next']);
  });
  it('splits at document start after frontmatter and on blank-preceded rules', () => {
    expect(splitSlides('---\ntitle: x\n---\n---\nA\n\n---\nB')).toEqual(['A', 'B']);
  });
  it('ignores rules inside fences', () => {
    expect(splitSlides('A\n\n```\ntext\n\n---\n```\n\n---\nB')).toEqual(['A\n\n```\ntext\n\n---\n```', 'B']);
  });
});

describe('rebaseRelativeLinks', () => {
  const r = (t: string) => rebaseRelativeLinks(t, 'a/b/src.md', 'c/dst.md');
  it('rewrites markdown links, embeds and path-relative wikilinks', () => {
    expect(r('[t](x.md) ![i](img/p%20q.png) [[./y]] [[../z|alias]] ![[./e.png]]')).toBe('[t](../a/b/x.md) ![i](../a/b/img/p%20q.png) [[../a/b/y]] [[../a/z|alias]] ![[../a/b/e.png]]');
  });
  it('keeps angle brackets, anchors and subpaths', () => {
    expect(r('[t](<my note.md#h>)')).toBe('[t](<../a/b/my note.md#h>)');
    expect(r('[t](x.md#h)')).toBe('[t](../a/b/x.md#h)');
  });
  it('leaves absolute, bare, URL and anchor links alone', () => {
    const t = '[a](/v/x.md) [[bare]] [u](https://e.com/x) [m](mailto:a@b.c) [h](#top) [[#h]]';
    expect(r(t)).toBe(t);
  });
  it('skips code and same-folder moves', () => {
    const t = '`[a](x.md)`\n```\n[b](x.md)\n```';
    expect(r(t)).toBe(t);
    expect(rebaseRelativeLinks('[a](x.md)', 'a/s.md', 'a/d.md')).toBe('[a](x.md)');
  });
  it('shortens paths when the destination is deeper', () => {
    expect(rebaseRelativeLinks('[a](../x.md)', 'a/s.md', 'a/b/d.md')).toBe('[a](../../x.md)');
    expect(rebaseRelativeLinks('[a](x.md)', 's.md', 'f/d.md')).toBe('[a](../x.md)');
    expect(rebaseRelativeLinks('[a](f/x.md)', 's.md', 'f/d.md')).toBe('[a](x.md)');
  });
});
