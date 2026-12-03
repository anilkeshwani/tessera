import { Compartment, EditorSelection, EditorState, Facet, Prec, type Extension } from '@codemirror/state';
import {
  EditorView, crosshairCursor, drawSelection, dropCursor, highlightSpecialChars, keymap, lineNumbers, rectangularSelection,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentLess, indentMore, insertTab } from '@codemirror/commands';
import { foldGutter, foldKeymap, foldService, indentOnInput, indentUnit } from '@codemirror/language';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from '@codemirror/autocomplete';
import type { App } from '@/core/app';
import type { Settings } from '@/core/settings';
import { markdownSupport } from './language';
import { markdownHighlighting } from './highlight';
import { deleteListMarker, indentListItems, insertNewlineContinueList, outdentListItems, parseListLine, indentColumns } from './lists';
import { pasteHandling } from './paste';
import { liveContext, type LiveContext } from '../live/context';
import { livePreview, sourceCodeLines, sourceLinkClicks } from '../live';
import { editorCompletionSources } from '../complete/sources';
import { searchPanel } from './searchPanel';

/** Keys the command registry owns; CodeMirror's defaults for them are dropped to avoid double handling. */
const COMMAND_KEYS = new Set([
  'Mod-i', 'Mod-b', 'Mod-k', 'Mod-l', 'Mod-/', 'Mod-e', 'Mod-[', 'Mod-]', 'Alt-ArrowUp', 'Alt-ArrowDown', 'Shift-Alt-ArrowUp', 'Shift-Alt-ArrowDown',
  'Mod-Shift-k', 'Mod-Alt-[', 'Mod-Alt-]', 'Mod-f', 'Mod-Alt-f', 'Mod-h', 'Mod-Enter', 'Alt-Enter', 'Mod-Alt-Enter', 'Mod-;', 'Mod-Shift-\\',
]);

const filterKeys = <T extends { key?: string; mac?: string }>(bindings: readonly T[]) => bindings.filter((b) => !b.key || !COMMAND_KEYS.has(b.key));

/** Markdown pairs typed over a selection wrap it: "*", "_", "~", "=", "`", "$". */
export const markdownPairsEnabled = Facet.define<boolean, boolean>({ combine: (v) => v[0] ?? true });

const wrapSelection = EditorView.inputHandler.of((view, from, to, text) => {
  if (from === to || text.length !== 1 || !'*_~=`$'.includes(text) || !view.state.facet(markdownPairsEnabled)) return false;
  const tr = view.state.changeByRange((r) =>
    r.empty
      ? { range: r }
      : { changes: [{ from: r.from, insert: text }, { from: r.to, insert: text }], range: EditorSelection.range(r.anchor + 1, r.head + 1) },
  );
  view.dispatch(view.state.update(tr, { userEvent: 'input.type' }));
  return true;
});

/** Folds list items over their more-indented children. Headings fold through the Markdown language. */
const listFold = foldService.of((state, lineStart, lineEnd) => {
  const line = state.doc.lineAt(lineStart);
  const item = parseListLine(line.text);
  if (!item) return null;
  const base = indentColumns(item.indent, state.tabSize);
  let end = -1;
  for (let n = line.number + 1; n <= state.doc.lines; n++) {
    const l = state.doc.line(n);
    if (!l.text.trim()) continue;
    const ws = /^[ \t]*/.exec(l.text.slice(item.quote.length))![0];
    if (indentColumns(ws, state.tabSize) <= base) break;
    end = l.to;
  }
  return end > lineEnd ? { from: lineEnd, to: end } : null;
});

export interface EditorCompartments {
  mode: Compartment;
  lineNumbers: Compartment;
  wrapPairs: Compartment;
  spell: Compartment;
  indent: Compartment;
  fold: Compartment;
  readable: Compartment;
}

export function createCompartments(): EditorCompartments {
  return {
    mode: new Compartment(),
    lineNumbers: new Compartment(),
    wrapPairs: new Compartment(),
    spell: new Compartment(),
    indent: new Compartment(),
    fold: new Compartment(),
    readable: new Compartment(),
  };
}

export function modeExtension(mode: 'live' | 'source'): Extension {
  return mode === 'live' ? livePreview() : [sourceLinkClicks, sourceCodeLines, EditorView.editorAttributes.of({ class: 'is-source-mode' })];
}

export function settingsExtensions(s: Settings, c: EditorCompartments) {
  const e = s.editor;
  return {
    lineNumbers: e.lineNumbers ? lineNumbers() : [],
    wrapPairs: [e.autoPairBrackets ? closeBrackets() : [], markdownPairsEnabled.of(e.autoPairMarkdown)],
    spell: EditorView.contentAttributes.of({ spellcheck: String(e.spellcheck), autocorrect: e.spellcheck ? 'on' : 'off', autocapitalize: 'sentences' }),
    indent: [EditorState.tabSize.of(e.tabSize), indentUnit.of(e.indentWithTabs ? '\t' : ' '.repeat(e.tabSize))],
    fold: e.foldHeadings || e.foldIndent ? [foldGutter({ openText: '▾', closedText: '▸' }), e.foldIndent ? listFold : []] : [],
    readable: EditorView.editorAttributes.of({ class: s.appearance.readableLineLength ? 'is-readable' : '' }),
    c,
  };
}

export function reconfigureSettings(view: EditorView, s: Settings, c: EditorCompartments): void {
  const x = settingsExtensions(s, c);
  view.dispatch({
    effects: [
      c.lineNumbers.reconfigure(x.lineNumbers),
      c.wrapPairs.reconfigure(x.wrapPairs),
      c.spell.reconfigure(x.spell),
      c.indent.reconfigure(x.indent),
      c.fold.reconfigure(x.fold),
      c.readable.reconfigure(x.readable),
    ],
  });
}

export function createExtensions(app: App | null, ctx: LiveContext, settings: Settings, mode: 'live' | 'source', c: EditorCompartments, extra: Extension[] = []): Extension[] {
  const x = settingsExtensions(settings, c);
  return [
    liveContext.of(ctx),
    markdownSupport(),
    markdownHighlighting(),
    history(),
    drawSelection(),
    dropCursor(),
    highlightSpecialChars(),
    EditorState.allowMultipleSelections.of(true),
    rectangularSelection(),
    crosshairCursor(),
    indentOnInput(),
    highlightSelectionMatches(),
    EditorView.lineWrapping,
    search({ top: true, createPanel: searchPanel }),
    app ? autocompletion({ override: editorCompletionSources(app), icons: false, activateOnTypingDelay: 50 }) : [],
    wrapSelection,
    pasteHandling(),
    Prec.high(
      keymap.of([
        { key: 'Enter', run: (v) => v.state.facet(smartListsEnabled) && insertNewlineContinueList(v) },
        { key: 'Tab', run: (v) => indentListItems(v) || (v.state.selection.ranges.some((r) => !r.empty) ? indentMore(v) : insertTab(v)), shift: (v) => outdentListItems(v) || indentLess(v) },
        { key: 'Backspace', run: deleteListMarker },
      ]),
    ),
    keymap.of([...closeBracketsKeymap, ...filterKeys(defaultKeymap), ...filterKeys(historyKeymap), ...filterKeys(searchKeymap), ...filterKeys(foldKeymap), ...completionKeymap]),
    smartListsEnabled.of(settings.editor.smartLists),
    c.mode.of(modeExtension(mode)),
    c.lineNumbers.of(x.lineNumbers),
    c.wrapPairs.of(x.wrapPairs),
    c.spell.of(x.spell),
    c.indent.of(x.indent),
    c.fold.of(x.fold),
    c.readable.of(x.readable),
    ...extra,
  ];
}

export const smartListsEnabled = Facet.define<boolean, boolean>({ combine: (v) => v[0] ?? true });
