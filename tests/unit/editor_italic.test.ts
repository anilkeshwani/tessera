import { describe, expect, it } from 'vitest';
import { EditorSelection, EditorState, type StateCommand } from '@codemirror/state';
import { toggleWrap } from '@/editor/cm/formatting';
import { italicMarkerFor } from '@/editor/cm/italic';
import { markdownSupport } from '@/editor/cm/language';
import { markContinuation, pendingMarks, visualWrap } from '@/editor/visual/marks';
import { DEFAULT_SETTINGS } from '@/core/settings';

/** `[` and `]` mark the selection, `|` a cursor. */
function run(marked: string, cmd: StateCommand): string {
  const caret = marked.indexOf('|');
  const from = caret >= 0 ? caret : marked.indexOf('[');
  const to = caret >= 0 ? caret : marked.indexOf(']') - 1;
  let state = EditorState.create({
    doc: marked.replace(/[|[\]]/g, ''),
    selection: EditorSelection.range(from, to),
    extensions: [markdownSupport(), pendingMarks, markContinuation],
  });
  cmd({ state, dispatch: (tr) => (state = tr.state) });
  return state.doc.toString();
}

const underscore = toggleWrap(DEFAULT_SETTINGS.editor.italicMarker);
const asterisk = toggleWrap('*');

describe('italicMarkerFor', () => {
  it('falls back to an asterisk beside a letter or digit', () => {
    expect(italicMarkerFor('a ', ' b', '_')).toBe('_');
    expect(italicMarkerFor('(', ')', '_')).toBe('_');
    expect(italicMarkerFor('é', '', '_')).toBe('*');
    expect(italicMarkerFor('', '2', '_')).toBe('*');
    expect(italicMarkerFor('', '', '*')).toBe('*');
  });
});

describe.each([['source', toggleWrap], ['visual', visualWrap]] as const)('%s italic', (_name, wrap) => {
  it('wraps with the chosen marker', () => {
    expect(run('a [word] b', wrap('_'))).toBe('a _word_ b');
    expect(run('a [word] b', wrap('*'))).toBe('a *word* b');
  });
  it('uses asterisks inside a word', () => {
    expect(run('foo[bar] baz', wrap('_'))).toBe('foo*bar* baz');
    expect(run('[foo]bar', wrap('_'))).toBe('*foo*bar');
  });
  it.each(['_', '*'] as const)('removes either marker with %s chosen', (m) => {
    expect(run('a _[word]_ b', wrap(m))).toBe('a word b');
    expect(run('a *[word]* b', wrap(m))).toBe('a word b');
  });
});

describe('source italic', () => {
  it('removes markers that are inside the selection', () => {
    expect(run('[_word_]', asterisk)).toBe('word');
    expect(run('[*word*]', underscore)).toBe('word');
  });
  it('adds to bold without removing it', () => {
    expect(run('**[word]**', underscore)).toBe('**_word_**');
    expect(run('__[word]__', asterisk)).toBe('__*word*__');
    expect(run('**[word]**', asterisk)).toBe('***word***');
  });
  it('removes italic from bold italic', () => {
    expect(run('***[word]***', underscore)).toBe('**word**');
  });
  it('inserts and removes an empty pair', () => {
    expect(run('a |', underscore)).toBe('a __');
    expect(run('a _|_', underscore)).toBe('a ');
    expect(run('a *|*', underscore)).toBe('a ');
    expect(run('a |', asterisk)).toBe('a **');
    expect(run('**|**', underscore)).toBe('**__**');
  });
});

describe('visual italic', () => {
  it('splits underscore italics inside a word with asterisks', () => {
    expect(run('_foo[bar]_', visualWrap('_'))).toBe('*foo*bar');
  });
});
