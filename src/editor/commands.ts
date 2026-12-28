import type { EditorView } from '@codemirror/view';
import type { StateCommand } from '@codemirror/state';
import { EditorSelection } from '@codemirror/state';
import {
  addCursorAbove, addCursorBelow, copyLineDown, copyLineUp, cursorMatchingBracket, deleteLine, indentLess, indentMore, insertBlankLine,
  moveLineDown, moveLineUp, selectLine, undoSelection,
} from '@codemirror/commands';
import { expandSelection, shrinkSelection } from './selectionHistory';
import { foldAll, foldCode, unfoldAll, unfoldCode, foldedRanges } from '@codemirror/language';
import {
  SearchQuery, findNext, findPrevious, getSearchQuery, gotoLine, openSearchPanel, searchPanelOpen, selectMatches, selectNextOccurrence,
  selectSelectionMatches, setSearchQuery,
} from '@codemirror/search';
import type { App } from '@/core/app';
import type { Command } from '@/core/commands';
import type { MarkdownMode, MarkdownViewState } from './api';
import {
  cycleChecklist, cycleHeading, insertCallout, insertCodeBlock, insertFootnote, insertHorizontalRule, insertMarkdownLink,
  insertWikilink, setHeading, toggleBlockquote, toggleList, toggleWrap,
} from './cm/formatting';
import { indentListItems, outdentListItems } from './cm/lists';
import { addProperty } from './live/header';
import { linkAt, openLinkFromEvent } from './live';
import { insertTablePicker } from './live/tableCommands';
import { tableControllerFor } from './live/table';
import { ctxOf, visualBehavior } from './live/context';
import { beginEmbedEdit, embedNear } from './embed/host';
import { requestReplace } from './cm/searchPanel';
import { armPlainPaste } from './cm/paste';
import { openHeadingPicker } from './headingPicker';
import { markdownToHtml } from './render/render';
import { readingFindFor, type ReadingFindHost } from './view/readingFindHost';
import type { EditorFeatureContext } from './view/context';
import { propertiesCollapsed, rememberProperties } from './properties/propertyDisplayState';

type EditorCommandOpts = { icon?: string; hidden?: boolean; allowDefault?: boolean };

function editorCommand(app: App, id: string, name: string, run: (view: EditorView) => unknown, opts: EditorCommandOpts = {}): Command {
  return {
    id: `editor:${id}`,
    name,
    icon: opts.icon,
    hidden: opts.hidden,
    allowDefault: opts.allowDefault,
    check(checking) {
      const ed = app.workspace.activeEditor();
      if (!ed) return false;
      if (!checking) {
        const cell = tableControllerFor(ed.cm)?.cellEditor;
        const target = cell && /^(toggle-(bold|italic|strikethrough|highlight|code|math|comment)|insert-(link|wikilink))$/.test(id) ? cell : ed.cm;
        if (target === ed.cm && ed.cm.state.facet(visualBehavior)?.command(id, ed.cm)) return true;
        run(target);
        target.focus();
      }
      return true;
    },
  };
}

const state = (cmd: StateCommand) => (v: EditorView) => cmd({ state: v.state, dispatch: v.dispatch });

/** Inserts an empty line above each cursor's line and moves the cursor onto it. */
const insertLineAbove = (v: EditorView) => {
  const tr = v.state.changeByRange((r) => {
    const line = v.state.doc.lineAt(r.head);
    const indent = /^\s*/.exec(line.text)![0];
    return { changes: { from: line.from, insert: indent + v.state.lineBreak }, range: EditorSelection.cursor(line.from + indent.length) };
  });
  v.dispatch(v.state.update(tr, { scrollIntoView: true, userEvent: 'input' }));
  return true;
};

/** A cursor at the end of every line the selection touches. */
const cursorsAtLineEnds = (v: EditorView) => {
  const ranges: ReturnType<typeof EditorSelection.cursor>[] = [];
  for (const r of v.state.selection.ranges) {
    const first = v.state.doc.lineAt(r.from).number;
    const last = v.state.doc.lineAt(r.to).number;
    for (let n = first; n <= last; n++) ranges.push(EditorSelection.cursor(v.state.doc.line(n).to));
  }
  if (!ranges.length) return false;
  v.dispatch({ selection: EditorSelection.create(ranges), scrollIntoView: true });
  return true;
};

/** Selects the word under the cursor when nothing is selected, then every occurrence of it. */
const selectAllOccurrencesOfWord = (v: EditorView) => {
  if (v.state.selection.main.empty) selectNextOccurrence(v);
  return selectSelectionMatches(v);
};

/** Flips one option of the find query; the panel's toggle buttons follow the query. */
const toggleSearchOption = (opt: 'caseSensitive' | 'regexp' | 'wholeWord') => (v: EditorView) => {
  if (!searchPanelOpen(v.state)) return false;
  const q = getSearchQuery(v.state);
  v.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: q.search, replace: q.replace, caseSensitive: q.caseSensitive, regexp: q.regexp, wholeWord: q.wholeWord, [opt]: !q[opt] })) });
  return true;
};

function activeMarkdownLeaf(app: App) {
  const leaf = app.workspace.activeLeaf();
  // An unlocked encrypted note hosts the same editor, so mode and find commands apply to it too.
  const type = leaf?.viewState().type;
  return leaf && (type === 'markdown' || type === 'encrypted-note') && leaf.viewState().file ? leaf : null;
}

/** In reading view the find commands drive the reading find bar, since there is no editor. */
function orInReading(app: App, cmd: Command, run: (find: ReadingFindHost) => void): Command {
  return {
    ...cmd,
    check(checking) {
      const leaf = activeMarkdownLeaf(app);
      const mode = ((leaf?.viewState().state ?? {}) as MarkdownViewState).mode ?? app.settings.store.editor.defaultMode;
      const find = leaf && mode === 'reading' ? readingFindFor(leaf.id) : null;
      if (!find) return cmd.check!(checking);
      if (!checking) run(find);
      return true;
    },
  };
}

function setMode(app: App, next: (current: MarkdownMode) => MarkdownMode): Command['check'] {
  return (checking) => {
    const leaf = activeMarkdownLeaf(app);
    if (!leaf) return false;
    if (!checking) {
      const st = (leaf.viewState().state ?? {}) as MarkdownViewState;
      const current = st.mode ?? app.settings.store.editor.defaultMode;
      leaf.patchState({ mode: next(current) });
    }
    return true;
  };
}

async function exportPdf(app: App, path: string, text: string): Promise<void> {
  const html = await markdownToHtml(app, text, path);
  const host = document.createElement('div');
  host.className = 'md-print md-rendered';
  const title = document.createElement('h1');
  title.className = 'md-print-title';
  title.textContent = path.replace(/^.*\//, '').replace(/\.md$/i, '');
  host.appendChild(title);
  const body = document.createElement('div');
  body.innerHTML = html;
  host.appendChild(body);
  document.body.appendChild(host);
  document.body.classList.add('is-printing');
  const done = () => {
    host.remove();
    document.body.classList.remove('is-printing');
    window.removeEventListener('afterprint', done);
  };
  window.addEventListener('afterprint', done);
  await new Promise((r) => requestAnimationFrame(() => r(null)));
  window.print();
  // Some engines never fire afterprint; print() blocks until the dialog closes there.
  setTimeout(done, 1000);
}

async function copyAsHtml(app: App, path: string, text: string): Promise<void> {
  const html = await markdownToHtml(app, text, path);
  try {
    if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
      await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([text], { type: 'text/plain' }) })]);
    } else {
      await navigator.clipboard.writeText(html);
    }
    app.ui.notice('Copied as HTML');
  } catch (err) {
    app.ui.notice(`Could not copy: ${err instanceof Error ? err.message : String(err)}`, { kind: 'error' });
  }
}

export function editorCommands(app: App, fx: EditorFeatureContext): Command[] {
  const ec = (id: string, name: string, run: (v: EditorView) => unknown, opts?: EditorCommandOpts) => editorCommand(app, id, name, run, opts);
  // Find commands run in the find panel too, so they must not move focus back to the text.
  const panelCommand = (id: string, name: string, run: (v: EditorView) => unknown, icon?: string): Command => ({
    id: `editor:${id}`,
    name,
    icon,
    check(checking) {
      const ed = app.workspace.activeEditor();
      if (!ed) return false;
      if (!checking) run(ed.cm);
      return true;
    },
  });
  const noteText = (): { path: string; text: string } | null => {
    const leaf = activeMarkdownLeaf(app);
    const path = leaf?.viewState().file;
    // Export and print never see decrypted text.
    if (!path || leaf!.viewState().type !== 'markdown') return null;
    const model = fx.docs.get(path);
    return { path, text: model ? model.text() : leaf!.editor?.getValue() ?? '' };
  };
  const followLink = (target: 'current' | 'tab' | 'split-right') => (v: EditorView) => {
    const href = linkAt(v, v.state.selection.main.head);
    if (!href) return;
    const fake = { metaKey: target !== 'current', ctrlKey: target !== 'current', altKey: target === 'split-right', button: 0 } as MouseEvent;
    openLinkFromEvent(app, href, app.workspace.activeEditor()?.path ?? '', target === 'current' ? null : fake);
  };
  const cmds: Command[] = [
    { id: 'editor:toggle-reading', name: 'Toggle reading view', icon: 'book-open', check: setMode(app, (m) => (m === 'reading' ? app.settings.store.editor.defaultMode === 'reading' ? 'live' : app.settings.store.editor.defaultMode : 'reading')) },
    { id: 'editor:toggle-source', name: 'Toggle live preview and source mode', icon: 'code', check: setMode(app, (m) => (m === 'source' ? 'live' : 'source')) },
    { id: 'editor:set-mode-live', name: 'Switch to live preview', icon: 'pencil', hidden: true, check: setMode(app, () => 'live') },
    { id: 'editor:set-mode-visual', name: 'Editor: use visual editing', icon: 'pencil', check: setMode(app, () => 'visual') },
    ec('show-markdown-line', 'Show Markdown for this line', () => {}, { icon: 'code' }),
    ec('toggle-bold', 'Toggle bold', state(toggleWrap('**')), { icon: 'bold' }),
    ec('toggle-italic', 'Toggle italic', (v) => state(toggleWrap(app.settings.store.editor.italicMarker))(v), { icon: 'italic' }),
    ec('toggle-strikethrough', 'Toggle strikethrough', state(toggleWrap('~~')), { icon: 'strikethrough' }),
    ec('toggle-highlight', 'Toggle highlight', state(toggleWrap('==')), { icon: 'highlighter' }),
    ec('toggle-code', 'Toggle inline code', state(toggleWrap('`')), { icon: 'code' }),
    ec('toggle-math', 'Toggle inline math', state(toggleWrap('$')), { icon: 'sigma' }),
    ec('insert-codeblock', 'Insert code block', state(insertCodeBlock), { icon: 'square-code' }),
    ec('toggle-comment', 'Toggle comment', state(toggleWrap('%%')), { icon: 'message-square' }),
    ec('insert-link', 'Insert Markdown link', state(insertMarkdownLink), { icon: 'link' }),
    ec('insert-wikilink', 'Insert internal link', state(insertWikilink), { icon: 'link-2' }),
    ec('toggle-bullet-list', 'Toggle bullet list', state(toggleList('bullet')), { icon: 'list' }),
    ec('toggle-numbered-list', 'Toggle numbered list', state(toggleList('ordered')), { icon: 'list-ordered' }),
    ec('toggle-checklist', 'Toggle checklist', state(toggleList('task')), { icon: 'list-checks' }),
    ec('toggle-checklist-status', 'Toggle checkbox status', state(cycleChecklist), { icon: 'square-check' }),
    ec('cycle-heading', 'Cycle heading level', state(cycleHeading), { icon: 'heading' }),
    ...[1, 2, 3, 4, 5, 6].map((n) => ec(`set-heading-${n}`, `Set heading ${n}`, state(setHeading(n)), { icon: `heading-${n}` })),
    ec('set-paragraph', 'Remove heading', state(setHeading(0)), { icon: 'pilcrow' }),
    ec('toggle-blockquote', 'Toggle blockquote', state(toggleBlockquote), { icon: 'quote' }),
    ec('insert-callout', 'Insert callout', state(insertCallout('note')), { icon: 'message-square-quote' }),
    { id: 'editor:insert-table', name: 'Insert table', icon: 'table', check: checking => { const view = app.workspace.activeEditor()?.cm; if (!view) return false; if (!checking) insertTablePicker(app, view); return true; } },
    ec('insert-hr', 'Insert horizontal rule', state(insertHorizontalRule), { icon: 'minus' }),
    ec('insert-footnote', 'Insert footnote', state(insertFootnote), { icon: 'superscript' }),
    ec('indent', 'Indent list', (v) => indentListItems(v) || indentMore(v), { icon: 'indent' }),
    ec('outdent', 'Unindent list', (v) => outdentListItems(v) || indentLess(v), { icon: 'outdent' }),
    ec('move-line-up', 'Move line up', moveLineUp, { icon: 'arrow-up' }),
    ec('move-line-down', 'Move line down', moveLineDown, { icon: 'arrow-down' }),
    ec('duplicate-line', 'Copy line down', copyLineDown, { icon: 'copy' }),
    ec('copy-line-up', 'Copy line up', copyLineUp, { icon: 'copy' }),
    ec('delete-line', 'Delete line', deleteLine, { icon: 'trash-2' }),
    ec('insert-line-below', 'Insert line below', insertBlankLine, { icon: 'between-horizontal-end' }),
    ec('insert-line-above', 'Insert line above', insertLineAbove, { icon: 'between-horizontal-start' }),
    ec('fold', 'Fold at cursor', foldCode, { icon: 'chevrons-down-up' }),
    ec('unfold', 'Unfold at cursor', unfoldCode, { icon: 'chevrons-up-down' }),
    ec('paste-plain', 'Paste without formatting', armPlainPaste, { icon: 'clipboard-paste', allowDefault: true, hidden: true }),
    ec('select-next-occurrence', 'Add selection to next match', selectNextOccurrence, { icon: 'text-cursor' }),
    ec('select-all-occurrences', 'Select all occurrences of selection', selectSelectionMatches, { icon: 'text-select' }),
    ec('select-all-occurrences-word', 'Select all occurrences of current word', selectAllOccurrencesOfWord, { icon: 'text-select' }),
    ec('add-cursor-above', 'Add cursor above', addCursorAbove, { icon: 'arrow-up' }),
    ec('add-cursor-below', 'Add cursor below', addCursorBelow, { icon: 'arrow-down' }),
    ec('add-cursors-line-ends', 'Add cursor at end of each selected line', cursorsAtLineEnds, { icon: 'text-cursor' }),
    ec('select-line', 'Select current line', selectLine, { icon: 'text-select' }),
    ec('undo-selection', 'Undo last cursor operation', undoSelection, { icon: 'undo-2' }),
    ec('expand-selection', 'Expand selection', expandSelection, { icon: 'expand' }),
    ec('shrink-selection', 'Shrink selection', shrinkSelection, { icon: 'shrink' }),
    ec('jump-to-bracket', 'Jump to matching bracket', cursorMatchingBracket, { icon: 'brackets' }),
    ec('go-to-line', 'Go to line', gotoLine, { icon: 'arrow-down-to-line' }),
    panelCommand('go-to-heading', 'Go to heading', (v) => openHeadingPicker(app, v), 'heading'),
    ec('fold-all', 'Fold all headings and lists', foldAll, { icon: 'fold-vertical' }),
    ec('unfold-all', 'Unfold all headings and lists', unfoldAll, { icon: 'unfold-vertical' }),
    ec('toggle-fold', 'Toggle fold at cursor', (v) => {
      const line = v.state.doc.lineAt(v.state.selection.main.head);
      let folded = false;
      foldedRanges(v.state).between(line.from, line.to + 1, () => {
        folded = true;
      });
      return folded ? unfoldCode(v) : foldCode(v);
    }, { icon: 'chevrons-down-up' }),
    ec('add-property', 'Add file property', addProperty, { icon: 'list-plus' }),
    {
      id: 'editor:toggle-properties', name: 'Toggle properties', icon: 'file-properties',
      check(checking) {
        const leaf = activeMarkdownLeaf(app);
        if (!leaf || ((leaf.viewState().state as MarkdownViewState | undefined)?.mode ?? app.settings.store.editor.defaultMode) === 'source') return false;
        const path = leaf.viewState().file!;
        if (!fx.docs.get(path)?.text().startsWith('---')) return false;
        if (!checking) {
          const root = document.querySelector(`[data-leaf="${CSS.escape(leaf.id)}"] .pp`);
          if (root?.classList.contains('pp-margin')) return true;
          const mode = app.settings.store.editor.properties;
          if (mode === 'hidden' || mode === 'source') {
            rememberProperties(app, path, false);
            app.settings.set('editor', 'properties', 'collapsed');
          } else rememberProperties(app, path, !propertiesCollapsed(app, path));
        }
        return true;
      },
    },
    ec('follow-link', 'Follow link under cursor', followLink('current'), { icon: 'external-link' }),
    ec('follow-link-new-tab', 'Open link under cursor in new tab', followLink('tab'), { icon: 'external-link' }),
    ec('follow-link-split', 'Open link under cursor to the right', followLink('split-right'), { icon: 'columns-2' }),
    ec('edit-embed', 'Edit embed at cursor', (v) => {
      const e = embedNear(v.state, v.state.selection.main.head);
      if (e) void beginEmbedEdit(v, e, 'start');
      else app.ui.notice('No embed on this line');
    }, { icon: 'pencil' }),
    ec('open-embed', 'Open embedded note', (v) => {
      const ctx = ctxOf(v.state);
      const e = embedNear(v.state, v.state.selection.main.head);
      if (e) openLinkFromEvent(app, e.linktext, ctx.path(), null);
      // Inside an embed editor with no embed at the cursor: the note being edited.
      else if (ctx.embedDepth) void app.workspace.openFile(ctx.path());
      else app.ui.notice('No embed on this line');
    }, { icon: 'external-link' }),
    orInReading(app, ec('find', 'Search current file', (v) => openSearchPanel(v), { icon: 'search' }), (f) => f.open()),
    ec('replace', 'Search and replace in current file', (v) => {
      requestReplace(v);
      openSearchPanel(v);
    }, { icon: 'replace' }),
    orInReading(app, panelCommand('find-next', 'Find next', (v) => (searchPanelOpen(v.state) ? findNext(v) : (openSearchPanel(v), true)), 'arrow-down'), (f) => f.step(1)),
    orInReading(app, panelCommand('find-previous', 'Find previous', (v) => (searchPanelOpen(v.state) ? findPrevious(v) : (openSearchPanel(v), true)), 'arrow-up'), (f) => f.step(-1)),
    panelCommand('find-toggle-case', 'Find: toggle match case', toggleSearchOption('caseSensitive'), 'case-sensitive'),
    panelCommand('find-toggle-regex', 'Find: toggle regular expression', toggleSearchOption('regexp'), 'regex'),
    panelCommand('find-toggle-word', 'Find: toggle whole word', toggleSearchOption('wholeWord'), 'whole-word'),
    panelCommand('find-select-all', 'Find: select all matches', (v) => {
      selectMatches(v);
      v.focus();
    }, 'text-select'),
    {
      id: 'editor:toggle-reading-side',
      name: 'Open reading view to the side',
      icon: 'book-open',
      check(checking) {
        const leaf = activeMarkdownLeaf(app);
        if (!leaf) return false;
        if (!checking) void app.workspace.openFile(leaf.viewState().file!, { target: 'split-right', state: { mode: 'reading' } });
        return true;
      },
    },
    {
      id: 'editor:export-pdf',
      name: 'Export to PDF',
      icon: 'printer',
      check(checking) {
        const note = noteText();
        if (!note) return false;
        if (!checking) void exportPdf(app, note.path, note.text);
        return true;
      },
    },
    {
      id: 'editor:copy-html',
      name: 'Copy note as HTML',
      icon: 'clipboard-copy',
      check(checking) {
        const note = noteText();
        if (!note) return false;
        if (!checking) void copyAsHtml(app, note.path, note.text);
        return true;
      },
    },
  ];
  return cmds;
}
