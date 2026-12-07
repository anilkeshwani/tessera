// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { EditorSelection, EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { markdown } from '@codemirror/lang-markdown';
import { expandSelection, shrinkSelection } from '@/editor/selectionHistory';

const make = (doc: string, sel: EditorSelection | ReturnType<typeof EditorSelection.cursor>) =>
  new EditorView({ state: EditorState.create({ doc, selection: sel, extensions: [markdown()] }), parent: document.body });
const ranges = (v: EditorView) => v.state.selection.ranges.map((r) => [r.from, r.to]);

describe('shrink selection', () => {
  it('returns exactly to each earlier selection, in order', () => {
    const v = make('# Title\n\nSome **bold** text here.\n', EditorSelection.cursor(19));
    const start = ranges(v);
    const seen = [start];
    for (let i = 0; i < 3; i++) if (expandSelection(v)) seen.push(ranges(v));
    expect(seen.length).toBeGreaterThan(1);
    for (let i = seen.length - 2; i >= 0; i--) {
      expect(shrinkSelection(v)).toBe(true);
      expect(ranges(v)).toEqual(seen[i]);
    }
    expect(shrinkSelection(v)).toBe(false);
    v.destroy();
  });

  it('keeps multiple ranges', () => {
    const v = make('one two\nthree four\n', EditorSelection.create([EditorSelection.cursor(1), EditorSelection.cursor(10)]));
    const start = ranges(v);
    expandSelection(v);
    expect(shrinkSelection(v)).toBe(true);
    expect(ranges(v)).toEqual(start);
    v.destroy();
  });

  it('forgets the history after the selection or text changes', () => {
    const v = make('Some **bold** text\n', EditorSelection.cursor(8));
    expandSelection(v);
    v.dispatch({ selection: EditorSelection.cursor(2) });
    expect(shrinkSelection(v)).toBe(false);
    expandSelection(v);
    v.dispatch({ changes: { from: 0, insert: 'x' } });
    expect(shrinkSelection(v)).toBe(false);
    v.destroy();
  });
});
