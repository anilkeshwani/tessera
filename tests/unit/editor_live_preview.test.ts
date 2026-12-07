// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { EditorSelection, EditorState, type Range } from '@codemirror/state';
import type { Decoration } from '@codemirror/view';
import { ensureSyntaxTree } from '@codemirror/language';
import { markdownSupport } from '@/editor/cm/language';
import { liveContext, type LiveContext } from '@/editor/live/context';
import { buildInline } from '@/editor/live/inline';
import { blockField, buildBlocks } from '@/editor/live/blocks';
import { budgetMs } from '../timingBudget';

const ctx: LiveContext = {
  app: null,
  path: () => 'Note.md',
  resolve: (p) => (p === 'Missing' ? null : `${p}.md`),
  properties: () => 'visible',
  showInlineTitle: () => false,
};

function state(doc: string, cursor: number): EditorState {
  const s = EditorState.create({ doc, selection: EditorSelection.cursor(cursor), extensions: [markdownSupport(), liveContext.of(ctx), blockField] });
  ensureSyntaxTree(s, doc.length, 5000);
  return EditorState.create({ doc, selection: EditorSelection.cursor(cursor), extensions: [markdownSupport(), liveContext.of(ctx), blockField] });
}

type Summary = { from: number; to: number; kind: string };

function summarize(decos: Range<Decoration>[], doc: string): Summary[] {
  return decos.map((d) => {
    const spec = d.value.spec as { widget?: { constructor: { name: string } }; class?: string };
    let kind: string;
    if (spec.widget) kind = spec.widget.constructor.name;
    else if (d.from === d.to && !spec.class) kind = 'line';
    else if (spec.class) kind = `mark:${spec.class}`;
    else kind = `hide:${doc.slice(d.from, d.to)}`;
    return { from: d.from, to: d.to, kind };
  });
}

function inline(doc: string, cursor: number): Summary[] {
  const s = state(doc, cursor);
  ensureSyntaxTree(s, doc.length, 5000);
  return summarize(buildInline(s, [{ from: 0, to: doc.length }]).decorations, doc);
}

const kinds = (xs: Summary[]) => xs.map((x) => x.kind);

describe('live preview inline decorations', () => {
  const doc = 'Some **bold** text\n\nnext line';
  it('hides bold markers when the cursor is elsewhere', () => {
    const k = kinds(inline(doc, doc.length));
    expect(k).toContain('hide:**');
    expect(k).toContain('mark:lp-strong');
  });
  it('reveals bold markers when the cursor touches them', () => {
    const k = kinds(inline(doc, 8));
    expect(k).not.toContain('hide:**');
    expect(k).toContain('mark:lp-formatting');
  });
  it('hides heading marks only off the line', () => {
    const d = '## Title\n\nbody';
    expect(kinds(inline(d, d.length))).toContain('hide:## ');
    expect(kinds(inline(d, 4))).not.toContain('hide:## ');
  });
  it('hangs revealed heading marks left of the text', () => {
    const d = '## Title\n\nbody';
    expect(inline(d, 4)).toContainEqual({ from: 0, to: 3, kind: 'mark:lp-heading-hang' });
    expect(kinds(inline(d, d.length))).not.toContain('mark:lp-heading-hang');
    expect(kinds(inline('  ## Title\n\nbody', 5))).not.toContain('mark:lp-heading-hang');
    expect(kinds(inline('## Title', 4))).not.toContain('mark:lp-heading-empty');
  });

  it('hangs the marks of an empty heading and keeps its line height', () => {
    const out = inline('## \n\nbody', 3);
    expect(out).toContainEqual({ from: 0, to: 3, kind: 'mark:lp-heading-hang' });
    expect(out).toContainEqual({ from: 0, to: 0, kind: 'mark:lp-heading-empty' });
    expect(inline('#\n\nbody', 1)).toContainEqual({ from: 0, to: 1, kind: 'mark:lp-heading-hang' });
  });
  it('shows wikilink alias and marks unresolved links', () => {
    const d = 'See [[Missing|the alias]] here\n\nx';
    const xs = inline(d, d.length);
    expect(xs.find((x) => x.kind.includes('internal-link'))?.kind).toContain('is-unresolved');
    expect(kinds(xs)).toContain('hide:[[Missing|');
    const resolved = inline('See [[Note]] here\n\nx', 18);
    expect(resolved.find((x) => x.kind.includes('internal-link'))?.kind).not.toContain('is-unresolved');
  });
  it('renders a heading subpath link as display text', () => {
    const d = 'Go [[Note#Part]] now\n\nx';
    expect(kinds(inline(d, d.length))).toContain('TextWidget');
  });
  it('turns bullets and tasks into widgets off-cursor', () => {
    const d = '- item\n- [ ] task\n\nend';
    const k = kinds(inline(d, d.length));
    expect(k).toContain('BulletWidget');
    expect(k).toContain('CheckboxWidget');
    const near = kinds(inline(d, 1));
    expect(near.filter((x) => x === 'BulletWidget')).toHaveLength(0);
  });
  it.each(['- item', '1. item', '- [ ] task', '- [x] task'])('marks measured hanging indents for %s', item => {
    const doc = `${item}\n\nend`;
    for (const cursor of [0, doc.length]) {
      const s = state(doc, cursor);
      const lines = (measure?: (text: string) => number) => buildInline(s, [{ from: 0, to: doc.length }], measure)
        .decorations.filter(d => d.value.spec.class?.includes('lp-list-line'));
      const measured = lines(text => text.length * 8);
      expect(measured).toHaveLength(1);
      expect(measured[0].value.spec.class).toContain('lp-list-hanging');
      expect(measured[0].value.spec.attributes.style).toContain('--lp-hang:');
      expect(lines()[0].value.spec.class).not.toContain('lp-list-hanging');
      expect(lines(() => 0)[0].value.spec.class).not.toContain('lp-list-hanging');
    }
  });
  it('styles tags and comments and replaces inline math', () => {
    const d = 'a #tag %%note%% $x^2$\n\nz';
    const k = kinds(inline(d, d.length));
    expect(k).toContain('mark:lp-tag tag');
    expect(k).toContain('mark:lp-comment');
    expect(k).toContain('MathWidget');
    expect(kinds(inline(d, 18))).not.toContain('MathWidget');
  });
  it('hides code fences and adds a header widget', () => {
    const d = '```js\nlet a = 1\n```\n\nz';
    const k = kinds(inline(d, d.length));
    expect(k).toContain('CodeHeaderWidget');
    expect(k).toContain('hide:```js');
  });
  it('replaces embeds off-cursor and appends them when revealed', () => {
    const d = '![[pic.png|100]]\n\nz';
    expect(inline(d, d.length).find((x) => x.kind === 'EmbedWidget')).toMatchObject({ from: 0, to: 16 });
    expect(inline(d, 3).find((x) => x.kind === 'EmbedWidget')).toMatchObject({ from: 16, to: 16 });
  });
});

describe('live preview block decorations', () => {
  const table = '| a | b |\n| - | - |\n| 1 | 2 |';
  it('replaces tables, callouts and display math with widgets', () => {
    const d = `${table}\n\n> [!note] Title\n> body\n\n$$\nx\n$$\n\nend`;
    const s = state(d, d.length);
    const k = summarize(buildBlocks(s), d);
    expect(k.map((x) => x.kind)).toEqual(['TableWidget', 'RenderedBlockWidget', 'MathWidget']);
    expect(k[0]).toMatchObject({ from: 0, to: table.length });
  });
  it('shows source when the cursor is inside', () => {
    const d = `> [!tip] T\n> body\n\nend`;
    expect(buildBlocks(state(d, 5))).toHaveLength(0);
    const t = `${table}\n\nend`;
    expect(buildBlocks(state(t, 12))).toHaveLength(0);
  });
  it('updates incrementally on edits and selection moves', () => {
    const d = `${table}\n\npara\n\n$$\nx\n$$\n`;
    let s = state(d, d.indexOf('para'));
    ensureSyntaxTree(s, d.length, 5000);
    const before = s.field(blockField).decos.size;
    expect(before).toBe(2);
    s = s.update({ selection: { anchor: d.indexOf('x\n$$') } }).state;
    expect(s.field(blockField).decos.size).toBe(1);
    s = s.update({ selection: { anchor: d.indexOf('para') } }).state;
    expect(s.field(blockField).decos.size).toBe(2);
    s = s.update({ changes: { from: d.indexOf('para'), insert: 'new ' } }).state;
    expect(s.field(blockField).decos.size).toBe(2);
  });
});

describe('live preview cost', () => {
  it('keeps per-keystroke state work small in a 10,000-line note', () => {
    const lines: string[] = [];
    for (let i = 0; i < 10000; i++) {
      if (i % 50 === 0) lines.push('| a | b |\n| - | - |\n| 1 | 2 |');
      else if (i % 7 === 0) lines.push(`- item ${i} **bold** [[Note]] #tag`);
      else lines.push(`Line ${i} with *em* and \`code\` and $x$.`);
    }
    const doc = lines.join('\n');
    let s = EditorState.create({ doc, selection: EditorSelection.cursor(doc.length), extensions: [markdownSupport(), liveContext.of(ctx), blockField] });
    ensureSyntaxTree(s, doc.length, 20000);
    s = s.update({}).state;
    const times: number[] = [];
    for (let i = 0; i < 50; i++) {
      const t0 = performance.now();
      const pos = Math.floor(doc.length / 2);
      s = s.update({ changes: { from: pos, insert: 'x' }, selection: { anchor: pos + 1 } }).state;
      buildInline(s, [{ from: Math.max(0, pos - 3000), to: Math.min(s.doc.length, pos + 3000) }]);
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    console.log('state update + viewport decorations, median ms', times[25].toFixed(2), 'p90', times[45].toFixed(2));
    expect(times[25]).toBeLessThan(budgetMs(8));
  });
});

describe('inline HTML and escaped link URLs', () => {
  const doc =
    'Given two [metric spaces](https://en.wikipedia.org/wiki/Metric_space "Metric space") (*X*, *d*<sub><i>X</i></sub>), the [metric](https://en.wikipedia.org/wiki/Metric_\\(mathematics\\) "Metric (mathematics)") and *x*<sub>1</sub>.\n\ncursor here';

  it('hides paired formatting tags and marks their content', () => {
    const out = inline(doc, doc.length);
    const hides = out.filter((d) => d.kind.startsWith('hide:')).map((d) => d.kind);
    for (const tag of ['<sub>', '<i>', '</i>', '</sub>']) expect(hides).toContain(`hide:${tag}`);
    const marks = out.filter((d) => d.kind === 'mark:lp-html-inline').map((d) => doc.slice(d.from, d.to));
    expect(marks).toContain('<i>X</i>');
    expect(marks).toContain('X');
    expect(marks).toContain('1');
  });

  it('keeps the tags visible while the cursor is inside them', () => {
    const at = doc.indexOf('<sub>1') + 5;
    const out = inline(doc, at);
    expect(out.some((d) => d.kind === 'hide:<sub>' && d.from === at - 5)).toBe(false);
  });

  it('unescapes parentheses in a link URL and hides the URL and title', () => {
    const out = inline(doc, doc.length);
    const raw = buildInline(state(doc, doc.length), [{ from: 0, to: doc.length }]).decorations;
    const hrefs = raw.map((d) => (d.value.spec as { attributes?: Record<string, string> }).attributes?.['data-href']).filter(Boolean);
    expect(hrefs).toContain('https://en.wikipedia.org/wiki/Metric_(mathematics)');
    expect(out.some((d) => d.kind.startsWith('hide:](https://en.wikipedia.org/wiki/Metric_\\(mathematics\\)'))).toBe(true);
  });

  it('leaves unknown or unpaired tags as text', () => {
    const d = 'a <script>x</script> b <sub>open only\n\nnext';
    const out = inline(d, d.length);
    expect(out.some((x) => x.kind === 'mark:lp-html-inline')).toBe(false);
    expect(out.some((x) => x.kind.startsWith('hide:<'))).toBe(false);
  });
});

describe('hanging heading marks CSS', () => {
  it('keeps the marks in flow inside embedded editors, which have no inset', async () => {
    const { readFileSync } = await import('node:fs');
    const css = readFileSync('src/styles/editor.css', 'utf8');
    expect(css).toMatch(/\.lp-embed-editor \.lp-heading-hang\s*\{[^}]*position:\s*static;[^}]*transform:\s*none;/);
  });
});
