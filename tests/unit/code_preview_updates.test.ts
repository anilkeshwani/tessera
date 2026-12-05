// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { ensureSyntaxTree } from '@codemirror/language';
import { markdownSupport } from '@/editor/cm/language';
import { codeEdit } from '@/editor/code/preview';

it.each([
  ['Ordinary words in a note.', 8, 'x', false],
  ['Ordinary words.\n\n```\ndef survey():\n    return 1\n```', 8, 'x', false],
  ['Ordinary words.\n\n```\ndef survey():\n    return 1\n```', 28, 'x', true],
  ['Ordinary words.', 8, '\n```\n', true],
] as const)('invalidates code only for code or structural edits', (doc, at, insert, relevant) => {
  const state = EditorState.create({ doc, extensions: markdownSupport() });
  ensureSyntaxTree(state, doc.length, 1000);
  const tr = state.update({ changes: { from: at, insert } });
  expect(codeEdit({ changes: tr.changes, startState: state, state: tr.state })).toBe(relevant);
});

it('detects a fence exposed by removing indentation', () => {
  const state = EditorState.create({ doc: '    ```\n    def survey():\n        return 1\n    ```', extensions: markdownSupport() });
  ensureSyntaxTree(state, state.doc.length, 1000);
  const tr = state.update({ changes: { from: 0, to: 4 } });
  expect(codeEdit({ changes: tr.changes, startState: state, state: tr.state })).toBe(true);
});
