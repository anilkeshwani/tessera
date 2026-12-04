// @vitest-environment happy-dom
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, describe, expect, it } from 'vitest';
import { GUTTER_DEBOUNCE_MS, gitGutter, gutterHunks, setGutterBase } from '@/features/git/gutter/extension';
import { blameText } from '@/features/git/gutter/blame';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
let view: EditorView | undefined;
afterEach(() => view?.destroy());

function mount(doc: string, base: string | null) {
  view = new EditorView({ state: EditorState.create({ doc, extensions: [gitGutter()] }), parent: document.body });
  view.dispatch({ effects: setGutterBase(base) });
  return view;
}

describe('gitGutter extension', () => {
  it('finds hunks against the base text as soon as the base arrives', async () => {
    const v = mount('a\nB\nc\nd\n', 'a\nb\nc\n');
    await wait(20);
    expect(gutterHunks(v.state)).toEqual([
      { oldStart: 1, oldCount: 1, newStart: 1, newCount: 1 },
      { oldStart: 3, oldCount: 0, newStart: 3, newCount: 1 },
    ]);
  });

  it('shows no hunks without a base (untracked note)', async () => {
    const v = mount('a\n', null);
    await wait(20);
    expect(gutterHunks(v.state)).toEqual([]);
  });

  it('recomputes only after the debounce, and not once per keystroke', async () => {
    const v = mount('a\nb\n', 'a\nb\n');
    await wait(20);
    const dispatches: number[] = [];
    const original = v.dispatch.bind(v);
    (v as unknown as { dispatch: (...a: unknown[]) => void }).dispatch = (...a: unknown[]) => {
      dispatches.push(Date.now());
      (original as (...x: unknown[]) => void)(...a);
    };
    for (let i = 0; i < 20; i++) original({ changes: { from: v.state.doc.length, insert: 'x' } });
    expect(gutterHunks(v.state)).toEqual([]);
    await wait(GUTTER_DEBOUNCE_MS + 80);
    expect(dispatches).toHaveLength(1);
    expect(gutterHunks(v.state)).toEqual([{ oldStart: 2, oldCount: 0, newStart: 2, newCount: 1 }]);
  });

  it('clears the hunks when the text returns to the base', async () => {
    const v = mount('a\nb\n', 'a\nb\n');
    v.dispatch({ changes: { from: 0, insert: 'z' } });
    await wait(GUTTER_DEBOUNCE_MS + 80);
    expect(gutterHunks(v.state)).toHaveLength(1);
    v.dispatch({ changes: { from: 0, to: 1, insert: '' } });
    await wait(GUTTER_DEBOUNCE_MS + 80);
    expect(gutterHunks(v.state)).toEqual([]);
  });
});

describe('blameText', () => {
  it('formats author, relative date and summary, and marks uncommitted lines', () => {
    const now = Date.UTC(2026, 0, 10) ;
    expect(blameText({ hash: 'a'.repeat(40), author: 'Ada', date: now / 1000 - 3 * 86400, summary: 'Fix typo', line: 1 }, now)).toBe('Ada, 3 d ago · Fix typo');
    expect(blameText({ hash: '0'.repeat(40), author: 'Not Committed Yet', date: 0, summary: '', line: 1 }, now)).toBe('Not committed yet');
    expect(blameText(undefined)).toBeNull();
  });
});
