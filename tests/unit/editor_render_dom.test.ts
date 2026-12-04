// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import type { App } from '@/core/app';
import { budgetMs } from '../timingBudget';

vi.mock('@/editor/deps', () => ({
  parseLinktext: (linktext: string) => {
    const i = linktext.indexOf('#');
    return i < 0 ? { path: linktext, subpath: '' } : { path: linktext.slice(0, i), subpath: linktext.slice(i) };
  },
  resolveSubpath: () => null,
  fuzzyMatch: () => null,
  updateFrontmatter: () => undefined,
}));

const { renderMarkdown, markdownToHtml } = await import('@/editor/render/render');
const { renderEmbed } = await import('@/editor/render/embed');
const { registerCodeBlockProcessor } = await import('@/editor/render/registry');

interface FakeOptions {
  files?: Record<string, string>;
}

function fakeApp({ files = {} }: FakeOptions = {}) {
  const openLink = vi.fn(async () => null);
  const process = vi.fn(async (path: string, fn: (t: string) => string) => {
    files[path] = fn(files[path] ?? '');
    return files[path];
  });
  const app = {
    settings: { store: { editor: { strictLineBreaks: false, properties: 'visible' } }, data: (_k: string, fb: unknown) => fb },
    metadata: {
      resolve: (p: string) => (files[p] !== undefined ? p : files[`${p}.md`] !== undefined ? `${p}.md` : null),
      getCache: () => undefined,
    },
    vault: { get: (p: string) => files[p] === undefined ? undefined : { path: p, isFolder: false }, read: async (p: string) => files[p] ?? '', resourceUrl: async (p: string) => `blob:${p}`, process },
    workspace: { openLink, openFile: vi.fn() },
    commands: { get: () => undefined, execute: vi.fn() },
    search: { search: async () => [], validate: () => null },
    ui: { notice: vi.fn() },
  };
  return { app: app as unknown as App, openLink, process, files };
}

function container(): HTMLElement {
  const el = document.createElement('div');
  document.body.append(el);
  return el;
}

describe('renderMarkdown', () => {
  it('does not request missing local images from raw HTML or Markdown', async () => {
    const { app } = fakeApp();
    const resource = vi.spyOn(app.vault, 'resourceUrl');
    const el = container();
    const handle = renderMarkdown(app, '<img src="missing-html.png" onerror="alert(1)">\n\n![Photo](missing-markdown.png)', 'a.md', el, { sync: true });
    await handle.done;
    expect(resource).not.toHaveBeenCalled();
    expect(el.querySelector('img[src]')).toBeNull();
    expect(el.querySelectorAll('.md-image-broken, .md-embed-missing')).toHaveLength(2);
    handle.dispose();
    el.remove();
  });

  it('exports tables without interactive controls or overflow fades', async () => {
    const { app } = fakeApp();
    const html = await markdownToHtml(app, '| Station | Count |\n| --- | --- |\n| Amber | 2 |', 'Survey.md');
    expect(html).toContain('<table class="md-table-static">');
    expect(html).toContain('--table-cell-min:7ch');
    expect(html).toContain('Amber');
    expect(html).not.toMatch(/lp-table|md-table-host|<button/);
  });
  it('strips scripts and event handlers', async () => {
    const { app } = fakeApp();
    const el = container();
    const h = renderMarkdown(app, 'Hi <img src="x.png" onerror="alert(1)">\n\n<script>alert(2)</script>\n\n<div onclick="x()">d</div>\n\n<iframe src="javascript:alert(3)"></iframe>\n\n<iframe src="https://example.com/v"></iframe>', 'a.md', el, { sync: true });
    await h.done;
    expect(el.querySelector('script')).toBeNull();
    expect(el.innerHTML).not.toContain('onerror');
    expect(el.innerHTML).not.toContain('onclick');
    expect(el.innerHTML).not.toContain('javascript:');
    expect(el.querySelectorAll('iframe')).toHaveLength(1);
    expect(el.textContent).toContain('d');
  });

  it('wraps blocks in sections with line ranges', async () => {
    const { app } = fakeApp();
    const el = container();
    const h = renderMarkdown(app, '# Title\n\npara one\nstill one\n\n- a\n- b', 'a.md', el, { sync: true, lineOffset: 5 });
    await h.done;
    const sections = [...el.querySelectorAll<HTMLElement>(':scope > .md-section')];
    expect(sections.map((s) => [s.dataset.lineStart, s.dataset.lineEnd])).toEqual([['5', '5'], ['7', '8'], ['10', '11']]);
    expect(el.classList.contains('md-rendered')).toBe(true);
    expect(el.querySelector('h1 .md-heading-collapse svg')).not.toBeNull();
  });

  it('renders a long note in chunks and finishes through done', async () => {
    const { app } = fakeApp();
    const el = container();
    const lines: string[] = [];
    for (let i = 0; i < 5000; i++) lines.push(i % 10 === 0 ? `## Heading ${i}` : `Line ${i} with some words in it.`, '');
    const h = renderMarkdown(app, lines.join('\n'), 'long.md', el);
    const first = el.querySelectorAll('.md-section').length;
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThanOrEqual(budgetMs(60));
    await h.done;
    expect(el.querySelectorAll('.md-section')).toHaveLength(5000);
    h.dispose();
  });

  it('ensureLine and findSubpath render late sections', () => {
    const { app } = fakeApp();
    const el = container();
    const lines: string[] = [];
    for (let i = 0; i < 400; i++) lines.push(`Paragraph ${i} ${'x'.repeat(80)}`, '');
    lines.push('## Deep heading', '', 'tail ^blk');
    const h = renderMarkdown(app, lines.join('\n'), 'n.md', el);
    expect(el.querySelector('[data-line-start="600"]')).toBeNull();
    const sec = h.ensureLine(600);
    expect(sec?.dataset.lineStart).toBe('600');
    expect(sec?.textContent).toContain('Paragraph 300');
    expect(h.findSubpath('#Deep heading')?.tagName).toBe('H2');
    expect(h.findSubpath('#^blk')?.textContent).toBe('tail');
    h.dispose();
  });

  it('toggles tasks through onTaskToggle', async () => {
    const { app } = fakeApp();
    const el = container();
    const onTaskToggle = vi.fn();
    const h = renderMarkdown(app, 'intro\n\n- [ ] one\n- [x] two', 'a.md', el, { sync: true, onTaskToggle, lineOffset: 3 });
    await h.done;
    const boxes = el.querySelectorAll<HTMLInputElement>('input.task-list-item-checkbox');
    boxes[0].click();
    expect(onTaskToggle).toHaveBeenLastCalledWith(5, 'x');
    boxes[1].click();
    expect(onTaskToggle).toHaveBeenLastCalledWith(6, ' ');
    expect(boxes[0].closest('li')?.classList.contains('is-checked')).toBe(true);
  });

  it('writes task toggles to the file by default', async () => {
    const { app, process, files } = fakeApp({ files: { 'a.md': 'x\n- [ ] one' } });
    const el = container();
    const h = renderMarkdown(app, files['a.md'], 'a.md', el, { sync: true });
    await h.done;
    el.querySelector<HTMLInputElement>('input.task-list-item-checkbox')!.click();
    await Promise.resolve();
    expect(process).toHaveBeenCalled();
    await process.mock.results[0].value;
    expect(files['a.md']).toBe('x\n- [x] one');
  });

  it('opens internal links with the right target', async () => {
    const { app, openLink } = fakeApp({ files: { 'Other.md': '' } });
    const el = container();
    const h = renderMarkdown(app, '[[Other#H]] [[Nope]]', 'a.md', el, { sync: true });
    await h.done;
    const [a, b] = el.querySelectorAll<HTMLElement>('a.internal-link');
    expect(b.classList.contains('is-unresolved')).toBe(true);
    a.click();
    expect(openLink).toHaveBeenLastCalledWith('Other#H', 'a.md', { target: 'current' });
    a.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true, metaKey: true }));
    expect(openLink).toHaveBeenLastCalledWith('Other#H', 'a.md', { target: 'tab' });
  });

  it('dispatches a search event for tags', async () => {
    const { app } = fakeApp();
    const el = container();
    const h = renderMarkdown(app, 'a #topic/sub', 'a.md', el, { sync: true });
    await h.done;
    const seen: string[] = [];
    window.addEventListener('tessera:search', (e) => seen.push((e as CustomEvent).detail.query));
    el.querySelector<HTMLElement>('a.tag')!.click();
    expect(seen).toEqual(['tag:#topic/sub']);
  });

  it('toggles foldable callouts and collapses heading sections', async () => {
    const { app } = fakeApp();
    const el = container();
    const h = renderMarkdown(app, '> [!note]- T\n> body\n\n# A\n\ntext\n\n## B\n\nmore\n\n# C', 'a.md', el, { sync: true });
    await h.done;
    const callout = el.querySelector('.callout')!;
    expect(callout.classList.contains('is-collapsed')).toBe(true);
    el.querySelector<HTMLElement>('.md-callout-title')!.click();
    expect(callout.classList.contains('is-collapsed')).toBe(false);
    el.querySelector<HTMLElement>('h1 .md-heading-collapse')!.click();
    const folded = [...el.querySelectorAll('.md-section')].map((s) => s.classList.contains('is-folded'));
    expect(folded).toEqual([false, false, true, true, true, false]);
  });

  it('runs registered code block processors before built-ins', async () => {
    const { app } = fakeApp();
    const el = container();
    const off = registerCodeBlockProcessor('Mermaid', (src, div) => {
      div.textContent = `custom:${src}`;
    });
    const h = renderMarkdown(app, '```mermaid\ngraph TD\n```\n\n```boom\nx\n```', 'a.md', el, { sync: true });
    const offBoom = registerCodeBlockProcessor('boom', () => {
      throw new Error('bad');
    });
    await h.done;
    expect(el.querySelector('.md-codeblock-processor')?.textContent).toBe('custom:graph TD');
    off();
    offBoom();
  });

  it('renders note embeds recursively and stops cycles', async () => {
    const { app } = fakeApp({ files: { 'a.md': 'A ![[b]]', 'b.md': 'B text ![[a]]' } });
    const el = container();
    const h = renderMarkdown(app, 'A ![[b]]', 'a.md', el, { sync: true });
    await h.done;
    expect(el.querySelector('.md-embed-content')?.textContent).toContain('B text');
    expect(el.querySelector('.md-embed-cycle')).not.toBeNull();
  });

  it('shows unresolved embeds as an inline link with a missing badge', async () => {
    const { app } = fakeApp();
    const el = container();
    const h = renderEmbed(app, 'Ghost', 'a.md', el);
    await h.done;
    const missing = el.querySelector<HTMLElement>('.md-embed-missing');
    expect(missing?.title).toContain('"Ghost" not found.');
    expect(missing?.querySelector('.md-embed-missing-badge')?.textContent).toBe('missing');
    expect(el.querySelector<HTMLElement>('.md-embed-create')?.dataset.href).toBe('Ghost');
    expect(el.querySelector<HTMLElement>('.md-embed-create')?.textContent).toBe('Ghost');
  });

  it('sizes image embeds', async () => {
    const { app } = fakeApp({ files: { 'pic.png': '' } });
    const el = container();
    const h = renderEmbed(app, 'pic.png', 'a.md', el, { alias: '120x80' });
    await h.done;
    const img = el.querySelector('img')!;
    expect(img.getAttribute('src')).toBe('blob:pic.png');
    expect(img.width).toBe(120);
    expect(img.height).toBe(80);
  });

  it('re-renders into the same container cleanly', async () => {
    const { app, openLink } = fakeApp({ files: { 'X.md': '' } });
    const el = container();
    renderMarkdown(app, '[[X]]', 'a.md', el, { sync: true });
    const h = renderMarkdown(app, '[[X]] again', 'a.md', el, { sync: true });
    await h.done;
    el.querySelector<HTMLElement>('a.internal-link')!.click();
    expect(openLink).toHaveBeenCalledTimes(1);
    expect(el.querySelectorAll('.md-section')).toHaveLength(1);
  });
});

describe('long lists', () => {
  it('split into sections that keep numbering and read as one list', () => {
    const { app } = fakeApp();
    const el = container();
    const items = Array.from({ length: 600 }, (_, i) => `${i + 1}. Item number ${i + 1} with enough text to make the list long`).join('\n');
    const h = renderMarkdown(app, items, 'a.md', el, { sync: true });
    const lists = [...el.querySelectorAll('.md-section > ol')];
    expect(lists.length).toBeGreaterThan(2);
    expect(lists[0].getAttribute('start')).toBeNull();
    const second = lists[1];
    expect(Number(second.getAttribute('start'))).toBe(lists[0].children.length + 1);
    expect(lists.slice(0, -1).every((l) => l.classList.contains('md-list-split'))).toBe(true);
    expect(lists[lists.length - 1].classList.contains('md-list-split')).toBe(false);
    expect(el.querySelectorAll('li')).toHaveLength(600);
    // Task lines still map to their source lines.
    expect(h.ensureLine(599)?.textContent).toContain('Item number 600');
    h.dispose();
  });
});
