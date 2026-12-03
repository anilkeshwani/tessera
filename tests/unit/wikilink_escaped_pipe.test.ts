// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { linkPathSpan } from '@/core/links';
import { parseMarkdown } from '@/core/metadata/parse';
import { parseWikilinkInner } from '@/editor/syntax/patterns';
import { renderCellHtml } from '@/editor/live/table';

vi.mock('@/editor/deps', () => ({
  parseLinktext: (linktext: string) => {
    const i = linktext.indexOf('#');
    return i < 0 ? { path: linktext, subpath: '' } : { path: linktext.slice(0, i), subpath: linktext.slice(i) };
  },
  resolveSubpath: () => null,
  fuzzyMatch: () => null,
  updateFrontmatter: () => undefined,
}));

// happy-dom drops anchors inside DOMPurify; the sanitizer is covered by the browser tests.
vi.mock('dompurify', () => ({ default: { sanitize: (html: string) => html } }));

const TABLE = '| Link | Note |\n| --- | --- |\n| [[Markdown cheat sheet\\|cheat]] | a |\n| [[Glossary#Terms\\|terms]] | b |\n';

describe('escaped pipes in table wikilinks', () => {
  it('metadata parser splits target and alias at \\|', () => {
    const c = parseMarkdown(TABLE);
    expect(c.links.map((l) => [l.path, l.subpath, l.display])).toEqual([
      ['Markdown cheat sheet', '', 'cheat'],
      ['Glossary', '#Terms', 'terms'],
    ]);
  });

  it('metadata parser treats \\# as a heading separator, never part of the name', () => {
    const c = parseMarkdown('See [[Markdown cheat sheet\\#Lists\\|lists]].\n');
    expect(c.links[0].path).toBe('Markdown cheat sheet');
    expect(c.links[0].subpath).toBe('#Lists');
    expect(c.links[0].display).toBe('lists');
  });

  it('editor link parser agrees', () => {
    expect(parseWikilinkInner('Markdown cheat sheet\\|cheat')).toMatchObject({ path: 'Markdown cheat sheet', alias: 'cheat' });
    expect(parseWikilinkInner('Markdown cheat sheet\\#Lists\\|lists')).toMatchObject({ path: 'Markdown cheat sheet', subpath: '#Lists', alias: 'lists' });
  });

  it('live preview table cells show the alias and link the target', () => {
    const div = document.createElement('div');
    div.innerHTML = renderCellHtml('[[Markdown cheat sheet\\|cheat]]');
    const a = div.querySelector('a.internal-link')!;
    expect(a.getAttribute('data-href')).toBe('Markdown cheat sheet');
    expect(a.textContent).toBe('cheat');
  });

  it('link rewriting keeps the escape characters', () => {
    const o = '[[Markdown cheat sheet\\#Lists\\|lists]]';
    const span = linkPathSpan(o, false)!;
    expect(o.slice(span.start, span.end)).toBe('Markdown cheat sheet');
    const t = '[[Markdown cheat sheet\\|cheat]]';
    const s2 = linkPathSpan(t, false)!;
    expect(t.slice(s2.start, s2.end)).toBe('Markdown cheat sheet');
  });
});
