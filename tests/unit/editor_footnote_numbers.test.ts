// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { ensureSyntaxTree } from '@codemirror/language';
import { markdownSupport } from '@/editor/cm/language';
import { footnoteNumbers } from '@/editor/live/footnoteNumbers';

function make(doc: string): EditorState {
  const s = EditorState.create({ doc, extensions: [markdownSupport(), footnoteNumbers] });
  ensureSyntaxTree(s, doc.length, 5000);
  return EditorState.create({ doc, extensions: [markdownSupport(), footnoteNumbers] });
}

const labels = (s: EditorState) => Object.fromEntries(s.field(footnoteNumbers).byLabel);
/** What a from-scratch state at the same text computes. */
const fresh = (s: EditorState) => labels(make(s.doc.toString()));

const DOC = 'A[^b] and B[^a] then A[^b] again.\n\nInline^[note] here.\n\n[^a]: first def\n[^b]: second def\n';

describe('footnote numbers', () => {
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
