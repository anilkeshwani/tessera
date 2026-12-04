// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EditorState } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import type { EditorView, ViewUpdate } from '@codemirror/view';
import { markdownSupport } from '@/editor/cm/language';
import { readingMargin } from '@/features/skin/editor/margin';
import { Rulers } from '@/features/skin/editor/rulers';
import { parsePatch } from '@/core/git/patch';
import { buildRows } from '@/features/git/diff/model';
import { hunkTitles } from '@/features/skin/editor/diffCards';
import { findFootnoteRefs, footnoteOrder, plainInline, scanFootnoteDefs, stackNotes } from '@/features/skin/editor/marginModel';
import { headingAt, scanHeadings, tickPositions, visibleTicks } from '@/features/skin/editor/rulerModel';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe('margin notes', () => {
  it('stacks notes at their lines and pushes overlapping ones down', () => {
    const tops = stackNotes(
      [
        { want: 100, height: 40 },
        { want: 110, height: 20 },
        { want: 300, height: 10 },
      ],
      0,
      12,
    );
    expect(tops).toEqual([100, 152, 300]);
  });

  it('keeps notes below the floor and stacks in want order, whatever the input order', () => {
    expect(stackNotes([{ want: 50, height: 10 }, { want: 0, height: 30 }], 80, 10)).toEqual([120, 80]);
  });

  it('reads definitions with continuation lines and skips frontmatter and fences', () => {
    const src = ['---', '[^x]: not a def', '---', 'Text[^1] and[^b].', '```', '[^c]: in code', '```', '[^1]: First note', '  continued here.', '', '[^b]: Second'].join('\n');
    const defs = scanFootnoteDefs(src.split('\n'));
    expect([...defs.keys()]).toEqual(['1', 'b']);
    expect(defs.get('1')!.text).toBe('First note continued here.');
    expect(src.slice(defs.get('b')!.textFrom)).toBe('Second');
  });

  it('finds references with definitions and inline footnotes, not definition labels', () => {
    const defs = new Map([['1', {}]]);
    const refs = findFootnoteRefs('a[^1] b[^zz] c^[inline *note*] [^1]: x', 10, defs);
    expect(refs).toEqual([
      { label: '1', pos: 11 },
      { label: null, pos: 24, text: 'inline *note*' },
    ]);
  });

  it('numbers footnotes by first reference, as reading view does', () => {
    const order = footnoteOrder('B[^b] then A[^a] and ^[inline] and B again[^b]\n\n[^a]: Alpha\n[^b]: Beta');
    expect(order).toEqual([
      { label: 'b', text: 'Beta' },
      { label: 'a', text: 'Alpha' },
      { label: null, text: 'inline' },
    ]);
  });

  it('excludes code spans and fenced code even when the visible range starts inside code', () => {
    const source = ['`[^a] ^[code]` and ``backtick ` [^a]``', '```md', '[^a] ^[fenced]', '```',
      '~~~', '[^a]', '~~~', '`multiline', '[^a]`', '', '    [^a]', '', 'Visible[^a] ^[inline]', '', '[^a]: Note'].join('\n');
    const state = EditorState.create({ doc: source, extensions: [markdownSupport()] });
    const defs = scanFootnoteDefs(source.split('\n'));
    const expected = [
      { label: 'a', pos: source.indexOf('Visible') + 7 },
      { label: null, pos: source.indexOf('^[inline]'), text: 'inline' },
    ];
    expect(findFootnoteRefs(source, 0, defs, syntaxTree(state))).toEqual(expected);
    const start = source.indexOf('[^a] ^[fenced]');
    expect(findFootnoteRefs(source.slice(start), start, defs, syntaxTree(state))).toEqual(expected);
  });

  it('moves rendered footnotes with their links and restores them on narrow panes and disposal', () => {
    let frame: FrameRequestCallback = () => {};
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frame = callback; return 1; });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    const observers: ResizeObserverCallback[] = [];
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: ResizeObserverCallback) { observers.push(callback); }
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    const root = document.body.appendChild(document.createElement('div'));
    root.dataset.mode = 'reading';
    root.setAttribute('data-margin-wide', '');
    const page = root.appendChild(document.createElement('div'));
    const host = page.appendChild(document.createElement('div'));
    host.className = 'md-rendered';
    // This fixture represents renderer output; node identity proves the margin never reparses source.
    host.innerHTML = '<p>Text<sup class="md-footnote-ref" data-footnote="1"><a href="#fn-1" id="fnref-1-0">1</a></sup></p><section class="md-footnotes"><ol><li class="md-footnote" id="fn-1"><p><a class="internal-link" href="Note" data-href="Note">Note</a> <em>emphasis</em> <code>code</code> <a href="https://example.com">Site</a> <a class="md-footnote-backref" href="#fnref-1-0">Back</a></p></li></ol></section>';
    const item = host.querySelector<HTMLElement>('#fn-1')!;
    const rendered = host.innerHTML;
    const link = item.querySelector<HTMLAnchorElement>('a')!;
    const original = item.innerHTML;
    const onClick = vi.fn();
    host.addEventListener('click', onClick);
    const decoration = readingMargin({ root, page, host, scroll: root, text: () => 'unused source', path: () => 'Synthetic.md', editAt: () => {} });
    decoration.rendered?.();
    frame(0);
    expect(host.querySelector('.skin-margin-col #fn-1')).toBe(item);
    expect(item.querySelector('a')).toBe(link);
    expect(item.tabIndex).toBe(0);
    link.focus();
    expect(document.activeElement).toBe(link);
    link.click();
    expect(onClick).toHaveBeenCalledOnce();
    expect(host.querySelectorAll('#fn-1')).toHaveLength(1);
    expect(item.querySelector('em')?.textContent).toBe('emphasis');
    expect(item.querySelector('code')?.textContent).toBe('code');

    observers[0]([{ contentRect: { width: 500 } } as ResizeObserverEntry], {} as ResizeObserver);
    frame(0);
    expect(item.closest('.md-footnotes')).not.toBeNull();
    expect(item.innerHTML).toBe(original);
    expect(item.hasAttribute('tabindex')).toBe(false);
    observers[0]([{ contentRect: { width: 1200 } } as ResizeObserverEntry], {} as ResizeObserver);
    frame(0);
    expect(item.closest('.skin-margin-col')).not.toBeNull();
    host.innerHTML = rendered;
    const replacement = host.querySelector<HTMLElement>('#fn-1')!;
    decoration.rendered?.();
    frame(0);
    expect(replacement).not.toBe(item);
    expect(host.querySelector('.skin-margin-col #fn-1')).toBe(replacement);
    expect(host.querySelectorAll('#fn-1')).toHaveLength(1);
    decoration.dispose();
    expect(replacement.closest('.md-footnotes')).not.toBeNull();
    expect(replacement.innerHTML).toBe(original);
    expect(host.querySelector('.skin-margin-col')).toBeNull();
  });

  it('reduces inline Markdown to reading text', () => {
    expect(plainInline('See [[Storm log|the log]], **bold**, `code` and [site](https://x.y).')).toBe('See the log, bold, code and site.');
  });
});

describe('heading ruler', () => {
  function fixture(source = '# First\n\n## Second\n\n### Third') {
    const dom = document.body.appendChild(document.createElement('div'));
    const scrollDOM = dom.appendChild(document.createElement('div'));
    const contentDOM = scrollDOM.appendChild(document.createElement('div'));
    let measure: { read: () => unknown; write: (value: unknown) => void };
    const view = {
      dom, scrollDOM, contentDOM,
      state: EditorState.create({ doc: source }),
      dispatch: vi.fn(),
      focus: vi.fn(),
      requestMeasure: vi.fn((request) => { measure = request; }),
      contentHeight: 1000, documentTop: 0, defaultCharacterWidth: 8,
      coordsAtPos: () => null,
      lineBlockAt: vi.fn((from: number) => ({ top: from * 10 })),
    };
    const plugin = new Rulers(view as unknown as EditorView);
    const toolbar = dom.querySelector<HTMLElement>('[role="toolbar"]')!;
    Object.defineProperty(toolbar, 'clientHeight', { value: 100 });
    return { plugin, toolbar, view, measure: () => measure.write(measure.read()), ticks: () => [...toolbar.querySelectorAll<HTMLButtonElement>('button')] };
  }

  it('keeps one tab stop while keys move focus and activate headings', () => {
    const f = fixture();
    const ticks = f.ticks();
    const key = (value: string) => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }));
    expect(f.toolbar.getAttribute('aria-label')).toBe('Heading ruler');
    expect(ticks.map((tick) => tick.getAttribute('aria-label'))).toEqual(['First', 'Second', 'Third']);
    expect(ticks.map((tick) => tick.tabIndex)).toEqual([0, -1, -1]);
    ticks[0].focus();
    key('ArrowDown');
    expect(document.activeElement).toBe(ticks[1]);
    expect(ticks.map((tick) => tick.tabIndex)).toEqual([-1, 0, -1]);
    key('End');
    expect(document.activeElement).toBe(ticks[2]);
    key('ArrowDown');
    expect(document.activeElement).toBe(ticks[2]);
    key('ArrowUp');
    expect(document.activeElement).toBe(ticks[1]);
    expect(f.view.dispatch).not.toHaveBeenCalled();
    key('Enter');
    key(' ');
    expect(f.view.dispatch).toHaveBeenCalledTimes(2);
    expect(f.view.dispatch.mock.calls[0][0].effects.value.range.head).toBe(Number(ticks[1].dataset.from));
    key('Home');
    key('ArrowUp');
    expect(document.activeElement).toBe(ticks[0]);
    key('Tab');
    expect(ticks.filter((tick) => tick.tabIndex === 0)).toEqual([ticks[0]]);
    f.view.dispatch.mockClear();
    ticks[2].click();
    expect(ticks.map((tick) => tick.tabIndex)).toEqual([-1, -1, 0]);
    // A click moves the caret to the heading and hands focus to the editor; keys leave focus on the ruler.
    expect(f.view.dispatch.mock.calls[0][0].selection).toEqual({ anchor: Number(ticks[2].dataset.from) });
    expect(f.view.focus).toHaveBeenCalledTimes(1);
    f.plugin.destroy();
  });

  it('retains one tab stop when headings disappear and return', () => {
    vi.useFakeTimers();
    const f = fixture();
    f.ticks()[2].focus();
    f.view.state = EditorState.create({ doc: '# Remaining' });
    f.plugin.update({ docChanged: true } as ViewUpdate);
    vi.advanceTimersByTime(250);
    expect(f.ticks().map((tick) => tick.tabIndex)).toEqual([0]);
    expect(document.activeElement).toBe(f.ticks()[0]);
    f.view.state = EditorState.create({ doc: 'No headings' });
    f.plugin.update({ docChanged: true } as ViewUpdate);
    vi.advanceTimersByTime(250);
    expect(f.toolbar.tabIndex).toBe(0);
    expect(document.activeElement).toBe(f.toolbar);
    f.view.state = EditorState.create({ doc: '# Returned' });
    f.plugin.update({ docChanged: true } as ViewUpdate);
    vi.advanceTimersByTime(250);
    expect(f.toolbar.tabIndex).toBe(-1);
    expect(document.activeElement).toBe(f.ticks()[0]);
    f.plugin.destroy();
  });

  it('moves only the viewport box on scroll and repositions ticks after geometry changes', () => {
    vi.useFakeTimers();
    const f = fixture();
    f.measure();
    const mutations = new MutationObserver(() => {});
    mutations.observe(f.view.dom, { attributes: true, subtree: true });
    f.view.lineBlockAt.mockClear();
    f.view.documentTop = -200;
    f.plugin.update({ viewportChanged: true } as ViewUpdate);
    f.plugin.onScroll();
    f.measure();
    expect(f.view.lineBlockAt).not.toHaveBeenCalled();
    const records = mutations.takeRecords();
    expect(records.length).toBeGreaterThan(0);
    expect(records.every((record) => (record.target as HTMLElement).classList.contains('skin-heading-ruler-view'))).toBe(true);
    expect(f.toolbar.querySelector<HTMLElement>('.skin-heading-ruler-view')!.style.transform).toBe('translateY(20px)');
    f.plugin.update({ geometryChanged: true } as ViewUpdate);
    vi.advanceTimersByTime(250);
    f.measure();
    expect(f.view.lineBlockAt).toHaveBeenCalledTimes(4);
    mutations.disconnect();
    f.plugin.destroy();
  });

  it('debounces heading lookups across edits and height changes while scrolling', () => {
    vi.useFakeTimers();
    const f = fixture(Array.from({ length: 1000 }, (_, i) => `# Heading ${i}`).join('\n'));
    f.measure();
    f.view.lineBlockAt.mockClear();
    for (let i = 0; i < 3; i++) {
      f.view.contentHeight += 10;
      f.plugin.update({ docChanged: true, geometryChanged: true } as ViewUpdate);
      f.measure();
      expect(f.view.lineBlockAt.mock.calls.length).toBeLessThanOrEqual(i + 1);
      vi.advanceTimersByTime(100);
    }
    f.view.lineBlockAt.mockClear();
    f.view.contentHeight += 10;
    f.plugin.onScroll();
    f.measure();
    expect(f.view.lineBlockAt).not.toHaveBeenCalled();
    vi.advanceTimersByTime(250);
    f.measure();
    expect(f.view.lineBlockAt).toHaveBeenCalledTimes(1001);
    f.view.lineBlockAt.mockClear();
    f.plugin.onScroll();
    f.measure();
    expect(f.view.lineBlockAt).not.toHaveBeenCalled();
    f.plugin.destroy();
  });

  it('finds ATX headings outside fences and frontmatter', () => {
    const src = ['---', '# not', '---', '# Title', 'text', '```', '# comment', '```', '## Method ##', '####### seven'].join('\n');
    const hs = scanHeadings(src.split('\n'));
    expect(hs.map((h) => [h.level, h.text])).toEqual([
      [1, 'Title'],
      [2, 'Method'],
    ]);
    expect(src.slice(hs[1].from).startsWith('## Method')).toBe(true);
  });

  it('scales heading tops to the ruler and keeps ticks apart', () => {
    expect(tickPositions([0, 500, 1000], 1000, 100)).toEqual([0, 50, 99]);
    expect(tickPositions([100, 101, 102], 1000, 100, 3)).toEqual([10, 13, 16]);
    expect(tickPositions([10], 0, 100)).toEqual([0]);
  });

  it('thins crowded ticks by level and always draws the current heading', () => {
    const ys = Array.from({ length: 40 }, (_, i) => i * 20);
    const levels = ys.map(() => 2);
    levels[10] = 1;
    const shown = visibleTicks(levels, ys, 800, 5);
    const count = shown.filter(Boolean).length;
    expect(count).toBeLessThanOrEqual(25);
    expect(count).toBeGreaterThan(10);
    expect(shown[10]).toBe(true);
    expect(shown[5]).toBe(true);
    expect(visibleTicks([1, 2, 3], [0, 40, 80], 800)).toEqual([true, true, true]);
  });

  it('finds the heading at or before a position', () => {
    const hs = scanHeadings(['# A', 'x', '## B', 'y'].values());
    expect(headingAt(hs, 0)).toBe(0);
    expect(headingAt(hs, 3)).toBe(0);
    expect(headingAt(hs, 6)).toBe(1);
    expect(headingAt([], 5)).toBe(-1);
  });
});

const PATCH = `diff --git a/Notes/Pools.md b/Notes/Pools.md
index 1111111..2222222 100644
--- a/Notes/Pools.md
+++ b/Notes/Pools.md
@@ -1,4 +1,4 @@
 ## Readings

-old line
+new line
 tail
@@ -20,3 +20,3 @@ some paragraph
 context
-x
+y
diff --git a/src/a.ts b/src/a.ts
index 1111111..2222222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -5,2 +5,2 @@ function main() {
-a
+b
`;

describe('diff cards', () => {
  it('titles a hunk by the nearest heading above its first change', () => {
    const [md, ts] = parsePatch(PATCH);
    expect(hunkTitles(md)).toEqual(['Readings', 'Readings']);
    expect(hunkTitles(ts)).toEqual(['function main() {']);
  });

  it('uses the file text for headings outside the diff, skipping code fences', () => {
    const [md] = parsePatch(PATCH);
    const text = ['## Readings', '', 'new line', 'tail', '### Method', '```', '# not a heading', '```', ...Array(10).fill('p'), 'context', 'y', 'z'].join('\n');
    expect(hunkTitles(md, text)).toEqual(['Readings', 'Method']);
  });

  it('adds a card end row after each hunk only when cards are on', () => {
    const files = parsePatch(PATCH);
    const plain = buildRows(files, 'unified', new Set());
    const cards = buildRows(files, 'unified', new Set(), true);
    expect(plain.some((r) => r.k === 'end')).toBe(false);
    expect(cards.filter((r) => r.k === 'end')).toHaveLength(3);
    expect(cards.filter((r) => r.k !== 'end' && r.k !== 'sep')).toEqual(plain);
  });

  it('counts the unchanged lines between two hunk cards', () => {
    const cards = buildRows(parsePatch(PATCH), 'unified', new Set(), true);
    expect(cards.filter((r) => r.k === 'sep')).toEqual([{ k: 'sep', f: 0, n: 15 }]);
    expect(buildRows(parsePatch(PATCH), 'unified', new Set()).some((r) => r.k === 'sep')).toBe(false);
  });
});
