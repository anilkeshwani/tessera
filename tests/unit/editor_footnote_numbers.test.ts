// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Tree } from '@lezer/common';
import MarkdownIt from 'markdown-it';
import { footnotesPlugin } from '@/editor/render/plugins/footnotes';
import type { RenderEnv } from '@/editor/render/env';
import { EditorState } from '@codemirror/state';
import { ensureSyntaxTree } from '@codemirror/language';
import { markdownSupport } from '@/editor/cm/language';
import { footnoteNumbers } from '@/editor/live/footnoteNumbers';

function make(doc: string): EditorState {
  const s = EditorState.create({ doc, extensions: [markdownSupport(), footnoteNumbers] });
  expect(ensureSyntaxTree(s, doc.length, Infinity)).not.toBeNull();
  return s.update({}).state;
}

beforeEach(() => {
  // Completed-tree comparisons must not depend on wall-clock parser budgets under load.
  const now = Date.now();
  vi.spyOn(Date, 'now').mockReturnValue(now);
});
afterEach(() => vi.restoreAllMocks());

const labels = (s: EditorState) => Object.fromEntries(s.field(footnoteNumbers).byLabel);
const reading = new MarkdownIt().use(footnotesPlugin);
function expectReading(state: EditorState): void {
  const env: RenderEnv = {};
  reading.parse(state.doc.toString(), env);
  expect(labels(state), state.doc.toString()).toEqual(Object.fromEntries([...env.footnotes?.refs ?? []].map(([label, id]) => [label, id + 1])));
  expect([...state.field(footnoteNumbers).byPos.values()]).toEqual(env.footnotes?.list.flatMap((item, id) => item.inline ? [id + 1] : []) ?? []);
}
/** What a from-scratch state at the same text computes. */
const fresh = (s: EditorState) => labels(make(s.doc.toString()));

const DOC = 'A[^b] and B[^a] then A[^b] again.\n\nInline^[note] here.\n\n[^a]: first def\n[^b]: second def\n';

describe('footnote numbers', () => {
  it('finishes numbering when a deliberately incomplete parse catches up', () => {
    let tick = Date.now();
    vi.mocked(Date.now).mockImplementation(() => tick += 100);
    let state = EditorState.create({ doc: DOC, extensions: [markdownSupport(), footnoteNumbers] });
    expect(state.field(footnoteNumbers).complete).toBe(false);
    vi.mocked(Date.now).mockReturnValue(tick);
    expect(ensureSyntaxTree(state, state.doc.length, Infinity)).not.toBeNull();
    state = state.update({}).state;
    expect(state.field(footnoteNumbers).complete).toBe(true);
    expectReading(state);
    expect(labels(state)).toEqual({ b: 1, a: 2 });
  });

  it('numbers defined labels in order of first reference, inline notes in the same sequence', () => {
    const s = make(DOC);
    expect(labels(s)).toEqual({ b: 1, a: 2 });
    expect([...s.field(footnoteNumbers).byPos.values()]).toEqual([3]);
  });

  it('skips references without a definition and references inside code', () => {
    const s = make('x[^ghost] `y[^a]` z[^a]\n\n```\n[^a] in fence\n```\n\n[^a]: def\n');
    expect(labels(s)).toEqual({ a: 1 });
  });

  it('stays equal to a rescan through typing, deleting and line edits', () => {
    let s = make(DOC);
    const edits: { from: number; to?: number; insert: string }[] = [
      { from: 0, insert: 'Lead[^a] ' },
      { from: 3, insert: 'x' },
      { from: 0, to: 9, insert: '' },
      { from: s.doc.length, insert: '\nTail[^c]\n[^c]: third\n' },
      { from: 1, insert: '\n\n' },
    ];
    for (const e of edits) {
      s = s.update({ changes: e }).state;
      expect(labels(s)).toEqual(fresh(s));
    }
    expect(Object.keys(labels(s)).length).toBeGreaterThan(0);
  });

  it('rescans when a change opens a code fence over later references', () => {
    let s = make('one[^a]\n\ntwo[^b]\n\n[^a]: a\n[^b]: b\n');
    s = s.update({ changes: { from: 0, insert: '```\n' } }).state;
    expect(labels(s)).toEqual(fresh(s));
  });
});

describe('footnote review regressions', () => {
  it.each(['```', '~~~'])('renumbers beyond the next block when %s fences change', (fence) => {
    const doc = `Paragraph above.\n\n${fence}\nHidden[^a] ^[inline].\n\n[^a]: A\n${fence}\n\nTail[^b]\n\n[^b]: B`;
    let state = make(doc);
    expectReading(state);
    state = state.update({ changes: { from: 0, insert: `${fence}\n` } }).state;
    expectReading(state);
    expect(labels(state)).toEqual({ a: 1 });
    expect([...state.field(footnoteNumbers).byPos.values()]).toEqual([2]);
    state = state.update({ changes: { from: 0, to: fence.length + 1 } }).state;
    expectReading(state);
    expect(labels(state)).toEqual({ b: 1 });
  });

  it.each(['```', '~~~'])('matches reading view after single-character edits around %s fences', (fence) => {
    const doc = `Paragraph.\n\n${fence}\nHidden[^a] ^[inline].\n\n[^a]: A\n${fence}\n\nTail[^b]\n\n[^b]: B`;
    const original = make(doc);
    for (const insert of ['`', '~', ' ', 'x', '\n']) {
      for (let from = 0; from <= doc.length; from++) {
        const edited = original.update({ changes: { from, insert } }).state;
        expectReading(edited);
        expectReading(edited.update({ changes: { from, to: from + insert.length } }).state);
      }
    }
  });

  it('finds exposed references at the end of a long fenced block', () => {
    let state = make('Paragraph.\n\n```\n' + 'Code line.\n'.repeat(10_000) + '\nHidden[^a] ^[inline].\n\n[^a]: A\n```');
    state = state.update({ changes: { from: 0, insert: '```\n' } }).state;
    expectReading(state);
    expect(labels(state)).toEqual({ a: 1 });
  });

  it.each(['x', ' ', '.', '`'])('keeps ordinary %j edits local with distant fences and footnotes', (insert) => {
    const doc = 'Plain text here.\n\n```\nHidden[^hidden]\n```\n\n' + DOC.repeat(1000);
    let state = make(doc);
    ensureSyntaxTree(state, state.doc.length, 5000);
    state = state.update({}).state;
    const before = state.field(footnoteNumbers);
    const iterate = vi.spyOn(Tree.prototype, 'iterate');
    try {
      state = state.update({ changes: { from: 4, insert } }).state;
      expect(state.field(footnoteNumbers).byLabel).toBe(before.byLabel);
      expect(iterate.mock.calls.every(([spec]) => spec.to! - spec.from! < 100)).toBe(true);
    } finally {
      iterate.mockRestore();
    }
    expectReading(state);
  });

  it.each([
    '^[first\nsecond]\n\n[^a]\n\n[^a]: A',
    '[^a]: See [^b].\n\nText [^a] [^c].\n\n[^b]: B\n\n[^c]: C',
    'Text [^a].\n\n[^a]: See [^b].\n  More ^[inline].\n\n[^b]: B',
  ])('matches the reading parser before and after multiline edits: %s', (doc) => {
    let state = make(doc);
    expectReading(state);
    const pos = doc.indexOf(']');
    state = state.update({ changes: { from: pos, to: pos + 1 } }).state;
    expectReading(state);
    state = state.update({ changes: { from: pos, insert: ']' } }).state;
    expectReading(state);
  });

  it('invalidates an inline footnote when its closing line changes', () => {
    const doc = '^[first\nsecond]\n\n[^a]\n\n[^a]: A';
    let state = make(doc);
    const close = doc.indexOf(']');
    state = state.update({ changes: { from: close, to: close + 1 } }).state;
    expectReading(state);
    expect(labels(state)).toEqual({ a: 1 });
  });

  it('preserves numbering maps and mapped inline positions during ordinary typing', () => {
    let state = make('Plain text.\n\n' + DOC.repeat(1000));
    ensureSyntaxTree(state, state.doc.length, 5000);
    state = state.update({}).state;
    const before = state.field(footnoteNumbers);
    const oldPos = [...before.byPos.keys()][0];
    const iterate = vi.spyOn(Tree.prototype, 'iterate');
    state = state.update({ changes: { from: 4, insert: 'x' } }).state;
    const after = state.field(footnoteNumbers);
    expect(after.byLabel).toBe(before.byLabel);
    expect(after.byPos.get(oldPos + 1)).toBe(before.byPos.get(oldPos));
    expect(before.byPos.get(oldPos)).toBe(3);
    expect(iterate.mock.calls.every(([spec]) => spec.to! - spec.from! < 100)).toBe(true);
    iterate.mockRestore();
    expectReading(state);
  });

  it('does not walk the syntax tree for a backtick in 10,000 paragraphs without footnotes', () => {
    let state = make('A paragraph with **bold** words.\n\n'.repeat(10_000));
    ensureSyntaxTree(state, state.doc.length, 5000);
    state = state.update({}).state;
    const iterate = vi.spyOn(Tree.prototype, 'iterate');
    state = state.update({ changes: { from: 3, insert: '`' } }).state;
    expect(iterate).not.toHaveBeenCalled();
    iterate.mockRestore();
    expectReading(state);
  });

  it('discovers footnotes revealed by deleting code fences even when the cache was empty', () => {
    let state = make('```\nText [^a]\n\n[^a]: A\n```');
    expect(labels(state)).toEqual({});
    state = state.update({ changes: [{ from: 0, to: 4 }, { from: state.doc.length - 3, to: state.doc.length }] }).state;
    expectReading(state);
    expect(labels(state)).toEqual({ a: 1 });
  });

  it.each(['`', ' ', 'x', '\n', '[', ']', '^', ':'])('matches reading view after inserting and deleting %j at each position', (insert) => {
    const doc = '^[first\nsecond]\n\nText [^a] [^b].\n\n[^a]: See [^b].\n\n[^b]: B';
    const original = make(doc);
    for (let from = 0; from <= doc.length; from++) {
      const edited = original.update({ changes: { from, insert } }).state;
      expectReading(edited);
      expectReading(edited.update({ changes: { from, to: from + insert.length } }).state);
    }
  });
});
