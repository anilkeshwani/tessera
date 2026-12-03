import { describe, expect, it } from 'vitest';
import { EditorSelection, EditorState } from '@codemirror/state';
import { indentUnit } from '@codemirror/language';
import { markdownSupport } from '@/editor/cm/language';
import { deleteListMarker, indentListItems, insertNewlineContinueList, listEnter, outdentListItems, parseListLine, renumberChanges } from '@/editor/cm/lists';
import { cycleChecklist, cycleHeading, toggleList, toggleWrap } from '@/editor/cm/formatting';
import type { StateCommand } from '@codemirror/state';

function run(doc: string, cmd: StateCommand, cursor?: number | [number, number]): { doc: string; head: number; handled: boolean } {
  const caret = doc.indexOf('|');
  const text = caret >= 0 ? doc.replace('|', '') : doc;
  const sel = Array.isArray(cursor) ? EditorSelection.range(cursor[0], cursor[1]) : EditorSelection.cursor(cursor ?? (caret >= 0 ? caret : text.length));
  let state = EditorState.create({ doc: text, selection: sel, extensions: [markdownSupport(), indentUnit.of('\t')] });
  let handled = false;
  handled = cmd({ state, dispatch: (tr) => (state = tr.state) });
  return { doc: state.doc.toString(), head: state.selection.main.head, handled };
}

describe('parseListLine', () => {
  it('parses bullets, numbers, tasks and quotes', () => {
    expect(parseListLine('- a')).toMatchObject({ bullet: '-', ordered: false, task: null, content: 'a' });
    expect(parseListLine('  12) b')).toMatchObject({ bullet: '12', delim: ')', ordered: true, indent: '  ' });
    expect(parseListLine('- [x] done')).toMatchObject({ task: 'x', content: 'done' });
    expect(parseListLine('> * q')).toMatchObject({ quote: '> ', bullet: '*' });
    expect(parseListLine('---')).toBeNull();
    expect(parseListLine('text')).toBeNull();
    expect(parseListLine('-')).toMatchObject({ content: '' });
  });
});

describe('listEnter', () => {
  it('continues and exits', () => {
    expect(listEnter('- a', 3, '\t')).toEqual({ kind: 'continue', insert: '\n- ' });
    expect(listEnter('3. a', 4, '\t')).toEqual({ kind: 'continue', insert: '\n4. ' });
    expect(listEnter('- [x] a', 7, '\t')).toEqual({ kind: 'continue', insert: '\n- [ ] ' });
    expect(listEnter('- ', 2, '\t')).toEqual({ kind: 'replace-line', text: '' });
    expect(listEnter('\t- ', 3, '\t')).toEqual({ kind: 'replace-line', text: '- ' });
    expect(listEnter('> quote', 7, '\t')).toEqual({ kind: 'continue', insert: '\n> ' });
    expect(listEnter('> ', 2, '\t')).toEqual({ kind: 'replace-line', text: '' });
    expect(listEnter('plain', 5, '\t')).toBeNull();
  });
});

describe('list commands', () => {
  it('Enter continues a bullet and splits text', () => {
    expect(run('- ab|cd', insertNewlineContinueList).doc).toBe('- ab\n- cd');
  });
  it('Enter on an empty item exits the list', () => {
    expect(run('- a\n- |', insertNewlineContinueList).doc).toBe('- a\n');
  });
  it('Enter renumbers following items', () => {
    expect(run('1. a|\n2. b\n3. c', insertNewlineContinueList).doc).toBe('1. a\n2. \n3. b\n4. c');
  });
  it('Enter in a code block is not handled', () => {
    expect(run('```\n- a|\n```', insertNewlineContinueList).handled).toBe(false);
  });
  it('Tab indents and Shift-Tab outdents list items', () => {
    expect(run('- a\n- b|', indentListItems).doc).toBe('- a\n\t- b');
    expect(run('- a\n\t- b|', outdentListItems).doc).toBe('- a\n- b');
    expect(run('plain|', indentListItems).handled).toBe(false);
  });
  it('indenting an ordered item renumbers both levels', () => {
    expect(run('1. a\n2. b|\n3. c', indentListItems).doc).toBe('1. a\n\t1. b\n2. c');
  });
  it('Backspace after the marker removes it', () => {
    expect(run('- |a', deleteListMarker).doc).toBe('a');
    expect(run('- [ ] |a', deleteListMarker).doc).toBe('- a');
  });
  it('renumberChanges fixes a broken sequence', () => {
    const state = EditorState.create({ doc: '1. a\n1. b\n1. c' });
    const changes = renumberChanges(state, 2);
    expect(state.update({ changes }).state.doc.toString()).toBe('1. a\n2. b\n3. c');
  });
});

describe('formatting commands', () => {
  it('wraps and unwraps bold', () => {
    expect(run('a word b', toggleWrap('**'), [2, 6]).doc).toBe('a **word** b');
    expect(run('a **word** b', toggleWrap('**'), [4, 8]).doc).toBe('a word b');
    expect(run('a **wo|rd** b', toggleWrap('**')).doc).toBe('a word b');
    expect(run('a |b', toggleWrap('**')).doc).toBe('a ****b');
  });
  it('toggles lists, tasks and headings', () => {
    expect(run('x|', toggleList('bullet')).doc).toBe('- x');
    expect(run('- x|', toggleList('bullet')).doc).toBe('x');
    expect(run('- x|', toggleList('task')).doc).toBe('- [ ] x');
    expect(run('- [ ] x|', cycleChecklist).doc).toBe('- [x] x');
    expect(run('x|', cycleChecklist).doc).toBe('- [ ] x');
    expect(run('## x|', cycleHeading).doc).toBe('### x');
    expect(run('###### x|', cycleHeading).doc).toBe('x');
  });
});
