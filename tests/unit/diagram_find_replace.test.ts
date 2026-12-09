// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { labelMatches, replaceHtmlLabel, replaceLabels } from '@/features/diagrams/frame/findReplace';

describe('HTML label replacement', () => {
  it('changes text in nested elements while preserving attributes and comments', () => {
    const html = '<a href="/cat" title="cat > dog">Cat <strong>cat</strong></a><!-- cat -->';
    expect(replaceHtmlLabel(html, /cat/gi, 'dog')).toEqual({
      label: '<a href="/cat" title="cat > dog">dog <strong>dog</strong></a><!-- cat -->',
      replaced: 2,
    });
  });

  it('replaces the first occurrence across the label in single-match mode', () => {
    const html = '<b>A&amp;B</b> A&amp;B';
    expect(replaceHtmlLabel(html, /A&B/, '<i>$&</i>')).toEqual({
      label: '<b>&lt;i&gt;$&amp;&lt;/i&gt;</b> A&amp;B',
      replaced: 1,
    });
  });

  it('expands capture groups in regex replacements', () => {
    expect(replaceHtmlLabel('<b>one two</b> three four', /(\w+) (\w+)/g, '$2 $1', true)).toEqual({
      label: '<b>two one</b> four three',
      replaced: 2,
    });
  });

  it('preserves labels when the match is only in markup or spans text nodes', () => {
    const html = "<b title='cat'>c</b>at";
    expect(replaceHtmlLabel(html, /cat/g, 'dog')).toEqual({ label: html, replaced: 0 });
  });

  it('leaves script and style text alone', () => {
    const html = '<script>cat</script><style>.cat{}</style><b>cat</b>';
    expect(replaceHtmlLabel(html, /cat/g, 'dog')).toEqual({
      label: '<script>cat</script><style>.cat{}</style><b>dog</b>',
      replaced: 1,
    });
  });
});

interface Cell {
  id: string;
  value?: string | Element;
  html?: boolean;
  children?: Cell[];
}

function graphWith(...cells: Cell[]) {
  const root: Cell = { id: 'root', children: [{ id: 'layer', value: 'cat', children: cells }] };
  const model = {
    getRoot: () => root,
    getChildCount: (cell: Cell) => cell.children?.length ?? 0,
    getChildAt: (cell: Cell, index: number) => cell.children![index],
    isLayer: (cell: Cell) => cell === root.children![0],
    getValue: (cell: Cell) => cell.value,
    setValue: vi.fn((cell: Cell, value: Cell['value']) => { cell.value = value; }),
    beginUpdate: vi.fn(),
    endUpdate: vi.fn(),
  };
  return { model, isHtmlLabel: (cell: Cell) => !!cell.html };
}

describe('diagram label replacement', () => {
  it('updates nested labels and keeps wrapper attributes in one model edit', () => {
    const object = document.implementation.createDocument(null, 'object').documentElement;
    object.setAttribute('label', '<b>cat</b>');
    object.setAttribute('link', '/cat');
    const wrapped = { id: 'nested', value: object, html: true };
    const plain = { id: 'plain', value: 'Cat cat', children: [wrapped] };
    const graph = graphWith(plain);

    expect(replaceLabels(graph, 'cat', 'dog', { all: true })).toEqual({ replaced: 3, skipped: 0 });
    expect(graph.model.beginUpdate).toHaveBeenCalledTimes(1);
    expect(graph.model.endUpdate).toHaveBeenCalledTimes(1);
    expect(graph.model.setValue).toHaveBeenCalledTimes(2);
    expect(plain.value).toBe('dog dog');
    expect(wrapped.value.getAttribute('label')).toBe('<b>dog</b>');
    expect(wrapped.value.getAttribute('link')).toBe('/cat');
    expect(object.getAttribute('label')).toBe('<b>cat</b>');
  });

  it('uses the current cell and replaces one case-sensitive literal occurrence', () => {
    const first = { id: 'first', value: 'c.t' };
    const second = { id: 'second', value: 'CAT C.T cat c.t c.t' };
    const graph = graphWith(first, second);

    expect(replaceLabels(graph, 'c.t', '$&', { all: false, currentId: 'second', caseSensitive: true })).toEqual({ replaced: 1, skipped: 0 });
    expect(first.value).toBe('c.t');
    expect(second.value).toBe('CAT C.T cat $& c.t');
  });

  it('uses the selection in the frame when the caller leaves out the current cell', () => {
    const first = { id: 'first', value: 'cat' };
    const selected = { id: 'selected', value: 'cat' };
    const graph = { ...graphWith(first, selected), getSelectionCell: () => selected };

    expect(replaceLabels(graph, 'cat', 'dog', { all: false })).toEqual({ replaced: 1, skipped: 0 });
    expect(first.value).toBe('cat');
    expect(selected.value).toBe('dog');
  });

  it('skips invalid queries and missing current cells without opening an edit', () => {
    const graph = graphWith({ id: 'first', value: 'cat' });
    expect(replaceLabels(graph, '[', 'dog', { all: true, regex: true })).toEqual({ replaced: 0, skipped: 0 });
    expect(replaceLabels(graph, 'cat', 'dog', { all: false, currentId: 'missing' })).toEqual({ replaced: 0, skipped: 0 });
    expect(graph.model.beginUpdate).not.toHaveBeenCalled();
  });

  it('finds what replace changes: entities decode in HTML labels and stay literal in plain ones', () => {
    const html = { id: 'html', value: '<b>A&amp;B</b> x&nbsp;y', html: true };
    const plain = { id: 'plain', value: 'A&amp;B' };
    const split = { id: 'split', value: '<b>c</b>at', html: true };
    const graph = graphWith(html, plain, split);
    expect(labelMatches(graph, html, /A&B/i)).toBe(true);
    expect(labelMatches(graph, html, /x\u00a0y/)).toBe(true);
    expect(labelMatches(graph, plain, /A&B/i)).toBe(false);
    expect(labelMatches(graph, plain, /A&amp;B/i)).toBe(true);
    // Replace works inside one text node, so find does not match across elements either.
    expect(labelMatches(graph, split, /cat/)).toBe(false);
    expect(replaceLabels(graph, 'A&B', 'C', { all: true })).toEqual({ replaced: 1, skipped: 0 });
    expect(html.value).toBe('<b>C</b> x&nbsp;y');
    expect(plain.value).toBe('A&amp;B');
  });

  it('leaves locked cells and cells on locked layers alone and counts them', () => {
    const open = { id: 'open', value: 'cat' };
    const locked = { id: 'locked', value: 'cat' };
    const graph = { ...graphWith(open, locked), isCellLocked: (cell: Cell) => cell === locked };
    expect(replaceLabels(graph, 'cat', 'dog', { all: true })).toEqual({ replaced: 1, skipped: 1 });
    expect(open.value).toBe('dog');
    expect(locked.value).toBe('cat');
  });
});
