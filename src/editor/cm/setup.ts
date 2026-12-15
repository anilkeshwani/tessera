import { Compartment, EditorSelection, EditorState, Facet, Prec, type Extension } from '@codemirror/state';
import {
  EditorView, ViewPlugin, crosshairCursor, drawSelection, dropCursor, highlightSpecialChars, keymap, lineNumbers, rectangularSelection, type KeyBinding,
} from '@codemirror/view';
import {
  addCursorAbove, addCursorBelow, copyLineDown, copyLineUp, cursorMatchingBracket, cursorSyntaxLeft, cursorSyntaxRight, defaultKeymap, deleteLine,
  history, historyKeymap, indentLess, indentMore, insertBlankLine, insertTab, moveLineDown, moveLineUp, redoSelection, selectLine,
  selectParentSyntax, selectSyntaxLeft, selectSyntaxRight, toggleBlockComment, toggleComment, undoSelection,
} from '@codemirror/commands';
import { foldAll, foldCode, foldGutter, foldKeymap, foldService, indentOnInput, indentUnit, unfoldAll, unfoldCode } from '@codemirror/language';
import {
  findNext, findPrevious, gotoLine, highlightSelectionMatches, openSearchPanel, search, searchKeymap, selectNextOccurrence, selectSelectionMatches,
} from '@codemirror/search';
import type { CommandRegistry } from '@/core/commands';
import { codeMirrorKeyToChord } from '@/core/keybindings/keyFormats';
import type { OS } from '@/core/keybindings/keys';
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from '@codemirror/autocomplete';
import type { App } from '@/core/app';
import type { Settings } from '@/core/settings';
import { markdownSupport } from './language';
import { markdownHighlighting } from './highlight';
import { detectedCodePreview } from '../code/preview';
import { deleteListMarker, indentListItems, insertNewlineContinueList, outdentListItems, parseListLine, indentColumns, cursorListLineStart, selectListLineStart } from './lists';
import { pasteHandling } from './paste';
import { liveContext, visualMode, type LiveContext } from '../live/context';
import { livePreview, sourceCodeLines, sourceLinkClicks } from '../live';
import { editorCompletionSources } from '../complete/sources';
import { searchPanel } from './searchPanel';
import { lucideIcon } from '../render/icons';

/**
 * CodeMirror actions that are Tessera commands (or moved to other keys), so their CodeMirror key
 * entries are dropped: the keymap engine owns those keys, and unbinding the command really unbinds it.
 * Matched by function identity because CodeMirror spells keys in several ways ("Shift-Mod-k").
 */
const COMMAND_ACTIONS = new Set<unknown>([
  moveLineUp, moveLineDown, copyLineUp, copyLineDown, insertBlankLine, selectLine, selectParentSyntax, indentLess, indentMore, deleteLine,
  cursorMatchingBracket, toggleComment, toggleBlockComment, openSearchPanel, findNext, findPrevious, selectSelectionMatches, gotoLine,
  selectNextOccurrence, undoSelection, redoSelection, foldCode, unfoldCode, foldAll, unfoldAll, addCursorAbove, addCursorBelow,
  // Alt+Left/Right are Back and Forward on Windows and Linux.
  cursorSyntaxLeft, cursorSyntaxRight, selectSyntaxLeft, selectSyntaxRight,
]);

const osOf = (): OS => (typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? 'mac' : /Win/.test(typeof navigator !== 'undefined' ? navigator.platform : '') ? 'windows' : 'linux');

/**
 * Drops CodeMirror entries for actions that are commands, and makes the rest step aside whenever a
 * keybinding claims the key in the current context (a bound command that declined to run still owns it).
 */
export function commandAwareKeymap(bindings: readonly KeyBinding[], commands: CommandRegistry | null): KeyBinding[] {
  const os = commands?.os ?? osOf();
  const out: KeyBinding[] = [];
  for (const b of bindings) {
    if (COMMAND_ACTIONS.has(b.run) || COMMAND_ACTIONS.has(b.shift)) continue;
    if (!commands) {
      out.push(b);
      continue;
    }
    const name = (os === 'mac' ? b.mac : os === 'windows' ? b.win : b.linux) ?? b.key;
    const chord = name ? codeMirrorKeyToChord(name, os) : null;
    const shiftChord = name && b.shift ? codeMirrorKeyToChord(`Shift-${name}`, os) : null;
    const claimed = (c: string | null) => !!c && commands.claimsKey(c, document.activeElement);
    out.push({
      ...b,
      run: b.run && ((v) => !claimed(chord) && b.run!(v)),
      shift: b.shift && ((v) => !claimed(shiftChord) && b.shift!(v)),
    });
  }
  return out;
}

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

export function modeExtension(mode: 'live' | 'source' | 'visual'): Extension {
  if (mode === 'source') return [sourceLinkClicks, sourceCodeLines, EditorView.editorAttributes.of({ class: 'is-source-mode' })];
  if (mode === 'live') return livePreview();
  const slot = new Compartment();
  return [visualMode.of(true), EditorView.editorAttributes.of({ class: 'is-visual-mode' }), slot.of([EditorView.editable.of(false), EditorView.contentAttributes.of({ tabindex: '0' })]), ViewPlugin.define((view) => {
    let alive = true;
    void import('../visual').then(({ visualEditing }) => {
      if (alive) {
        const focused = view.hasFocus;
        view.dispatch({ effects: slot.reconfigure(visualEditing()) });
        view.dispatch({ selection: view.state.selection });
        if (focused) view.focus();
      }
    }).catch((error: unknown) => { if (alive) ctxOfError(view, error); });
    return { destroy() { alive = false; } };
  })];
}

function ctxOfError(view: EditorView, error: unknown): void {
  view.state.facet(liveContext).app?.ui.notice(`Could not load visual editing: ${String(error)}`, { kind: 'error' });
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

export function createExtensions(app: App | null, ctx: LiveContext, settings: Settings, mode: 'live' | 'source' | 'visual', c: EditorCompartments, extra: Extension[] = []): Extension[] {
  const x = settingsExtensions(settings, c);
  return [
    liveContext.of(ctx),
    markdownSupport(),
    markdownHighlighting(),
    detectedCodePreview,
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
    app ? autocompletion({ override: editorCompletionSources(app), icons: false, activateOnTypingDelay: 50, addToOptions: [{ position: 20, render: (completion) => completion.type === 'folder' ? lucideIcon('folder') : null }] }) : [],
    wrapSelection,
    pasteHandling(),
    Prec.high(
      keymap.of([
        { key: 'Enter', run: (v) => v.state.facet(smartListsEnabled) && insertNewlineContinueList(v) },
        { key: 'Tab', run: (v) => indentListItems(v) || (v.state.selection.ranges.some((r) => !r.empty) ? indentMore(v) : insertTab(v)), shift: (v) => outdentListItems(v) || indentLess(v) },
        { key: 'Backspace', run: deleteListMarker },
      ]),
    ),
    keymap.of([...closeBracketsKeymap, ...commandAwareKeymap([...LIST_LINE_START_KEYMAP, ...defaultKeymap, ...historyKeymap, ...searchKeymap, ...foldKeymap], app?.commands ?? null), ...completionKeymap]),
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

// The same keys as the default line start. Ctrl-a on a Mac stays the plain line start.
const LIST_LINE_START_KEYMAP: KeyBinding[] = [
  { key: 'Home', run: cursorListLineStart, shift: selectListLineStart },
  { mac: 'Cmd-ArrowLeft', run: cursorListLineStart, shift: selectListLineStart },
];

export const smartListsEnabled = Facet.define<boolean, boolean>({ combine: (v) => v[0] ?? true });
