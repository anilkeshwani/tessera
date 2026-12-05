import { expect, it, vi } from 'vitest';
import { EditorState } from '@codemirror/state';
import { DocInput, ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import { markdownSupport } from '@/editor/cm/language';
import { GFM, parser } from '@lezer/markdown';
import { TreeFragment } from '@lezer/common';
import { largeParagraph } from '@/editor/syntax/large_paragraph';
import { incrementalParagraphs } from '@/editor/syntax/incrementalParagraphs';

const text = '# Survey\n\n' + 'Invented observations of clear water.\n'.repeat(2000) + '\n## End\n';
const plain = parser.configure(largeParagraph);
const nodes = (tree: ReturnType<typeof plain.parse>) => {
  const result: string[] = [];
  tree.iterate({ enter: node => { result.push(`${node.name}:${node.from}:${node.to}`); } });
  return result;
};

it.each([
  { from: 36_019, to: 36_019, insert: 'sample' },
  { from: 36_019, to: 36_021, insert: '' },
  { from: 36_019, to: 36_022, insert: 'water' },
  { from: 36_019, to: 36_019, insert: '\n\n## Heading\n' },
  { from: 36_019, to: 36_019, insert: '\n```\n' },
  { from: 10, to: 10, insert: '- ' },
  { from: 36_019, to: 36_019, insert: '**' },
])('matches a full parse after $insert', change => {
  const cached = parser.configure([largeParagraph, incrementalParagraphs()]);
  let doc = text, tree = cached.parse(doc);
  for (let i = 0; i < 4; i++) {
    const next = doc.slice(0, change.from) + change.insert + doc.slice(change.to);
    const fragments = TreeFragment.applyChanges(TreeFragment.addTree(tree), [{ fromA: change.from, toA: change.to, fromB: change.from, toB: change.from + change.insert.length }]);
    tree = cached.parse(next, fragments);
    expect(nodes(tree)).toEqual(nodes(plain.parse(next)));
    doc = next;
  }
});

it('bounds input reads for a word edit in a 16 MB paragraph', () => {
  const cached = parser.configure([largeParagraph, incrementalParagraphs()]);
  const doc = 'Invented observations of clear water.\n'.repeat(450_000);
  const tree = cached.parse(doc);
  const at = doc.indexOf('observations', 8_000_000) + 5;
  const next = doc.slice(0, at) + 'x' + doc.slice(at);
  let read = 0;
  const input = {
    length: next.length, lineChunks: false,
    chunk(from: number) { read += Math.min(256, next.length - from); return next.slice(from, from + 256); },
    read(from: number, to: number) { read += to - from; return next.slice(from, to); },
  };
  const fragments = TreeFragment.applyChanges(TreeFragment.addTree(tree), [{ fromA: at, toA: at, fromB: at, toB: at + 1 }]);
  expect(nodes(cached.parse(input, fragments))).toEqual(nodes(plain.parse(next)));
  expect(read).toBeLessThan(1024);
});

it('falls back when another edit removes the document suffix', () => {
  const cached = parser.configure([largeParagraph, incrementalParagraphs()]);
  const tree = cached.parse(text);
  const from = 36_019, tail = text.lastIndexOf('\n## End');
  const next = text.slice(0, from) + 'x' + text.slice(from, tail);
  const fragments = TreeFragment.applyChanges(TreeFragment.addTree(tree), [
    { fromA: from, toA: from, fromB: from, toB: from + 1 },
    { fromA: tail, toA: text.length, fromB: tail + 1, toB: tail + 1 },
  ]);
  expect(nodes(cached.parse(next, fragments))).toEqual(nodes(plain.parse(next)));
});

it.each([
  { header: 'Alpha \\| Beta | Gamma', delimiter: '| --- | --- | --- |', needle: '\\', insert: 'x', remove: 0 },
  { header: 'Alpha | word', delimiter: '| --- |', needle: ' ', insert: '', remove: 4 },
])('reparses a word edit that changes table columns ($header)', ({ header, delimiter, needle, insert, remove }) => {
  const full = parser.configure([GFM, largeParagraph]);
  const cached = full.configure(incrementalParagraphs());
  const doc = 'Invented observations.\n'.repeat(3000) + header + '\n' + delimiter + '\n' + 'Footer observations.\n'.repeat(20);
  const from = doc.indexOf(header) + (remove ? header.lastIndexOf(needle) : header.indexOf(needle)) + 1;
  const next = doc.slice(0, from) + insert + doc.slice(from + remove);
  const tree = cached.parse(doc);
  const fragments = TreeFragment.applyChanges(TreeFragment.addTree(tree), [{ fromA: from, toA: from + remove, fromB: from, toB: from + insert.length }]);
  const expected = full.parse(next);
  expect(nodes(expected).some(node => node.startsWith('Table:'))).toBe(true);
  expect(nodes(cached.parse(next, fragments))).toEqual(nodes(expected));
  let state = EditorState.create({ doc, extensions: markdownSupport() });
  ensureSyntaxTree(state, doc.length, 10_000);
  state = state.update({ changes: { from, to: from + remove, insert } }).state;
  const reference = EditorState.create({ doc: next, extensions: markdownSupport() });
  expect(nodes(ensureSyntaxTree(state, next.length, 10_000)!)).toEqual(nodes(ensureSyntaxTree(reference, next.length, 10_000)!));
});

it('bounds input reads for a word edit far into a long line', () => {
  const doc = 'Invented observations ' + 'a'.repeat(6_000_000);
  let state = EditorState.create({ doc, extensions: markdownSupport() });
  ensureSyntaxTree(state, state.doc.length, 10_000);
  const read = vi.spyOn(DocInput.prototype, 'read');
  try {
    state = state.update({ changes: { from: 3_000_000, insert: 'x' } }).state;
    ensureSyntaxTree(state, state.doc.length, 10_000);
    expect(read.mock.calls.reduce((sum, [from, to]) => sum + to - from, 0)).toBeLessThan(1024);
  } finally { read.mockRestore(); }
});

it.each([false, true])('reuses the paragraph through viewport-limited parsing (complete: %s)', complete => {
  const doc = '# Survey\n\n' + 'Invented observations of clear water.\n'.repeat(170_000);
  let state = EditorState.create({ doc, extensions: markdownSupport() });
  if (complete) ensureSyntaxTree(state, state.doc.length, 10_000);
  expect(syntaxTree(state).length).toBe(doc.length);
  const read = vi.spyOn(DocInput.prototype, 'read');
  try {
    const at = state.doc.line(85_000).to;
    state = state.update({ changes: { from: at, insert: 'x' } }).state;
    ensureSyntaxTree(state, state.doc.length, 10_000);
    expect(read.mock.calls.reduce((sum, [from, to]) => sum + to - from, 0)).toBeLessThan(1024);
  } finally { read.mockRestore(); }
});
