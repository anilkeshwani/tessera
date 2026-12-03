// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import type { App } from '@/core/app';

vi.mock('@/editor/deps', () => ({
  parseLinktext: (linktext: string) => {
    const i = linktext.indexOf('#');
    return i < 0 ? { path: linktext, subpath: '' } : { path: linktext.slice(0, i), subpath: linktext.slice(i) };
  },
  resolveSubpath: () => null,
  fuzzyMatch: () => null,
  updateFrontmatter: () => undefined,
}));

const TABLE = '| Link | Note |\n| --- | --- |\n| [[Markdown cheat sheet\\|cheat]] | a |\n| [[Glossary#Terms\\|terms]] | b |\n';

describe('escaped pipes in table wikilinks', () => {
  it('reading view renders the table link with its alias', async () => {
    const { renderMarkdown } = await import('@/editor/render/render');
    const app = {
      settings: { store: { editor: { strictLineBreaks: false, properties: 'visible' } }, data: (_k: string, fb: unknown) => fb },
      metadata: { resolve: (p: string) => (p === 'Markdown cheat sheet' || p === 'Glossary' ? `${p}.md` : null), getCache: () => undefined },
      vault: { read: async () => '', resourceUrl: async (p: string) => `blob:${p}`, process: vi.fn() },
      workspace: { openLink: vi.fn(), openFile: vi.fn() },
      commands: { get: () => undefined, execute: vi.fn() },
      search: { search: async () => [], validate: () => null },
      ui: { notice: vi.fn() },
    } as unknown as App;
    const el = document.createElement('div');
    document.body.append(el);
    const h = renderMarkdown(app, TABLE, 'a.md', el, { sync: true });
    await h.done;
    const links = [...el.querySelectorAll('td a.internal-link')].map((a) => [a.getAttribute('data-href'), a.textContent]);
    expect(links).toEqual([
      ['Markdown cheat sheet', 'cheat'],
      ['Glossary#Terms', 'terms'],
    ]);
    expect(el.querySelectorAll('td')).toHaveLength(4);
  });

});
