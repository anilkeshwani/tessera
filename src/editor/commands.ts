import type { EditorView } from '@codemirror/view';
import type { StateCommand } from '@codemirror/state';
import { copyLineDown, deleteLine, indentLess, indentMore, moveLineDown, moveLineUp } from '@codemirror/commands';
import { foldAll, foldCode, unfoldAll, unfoldCode, foldedRanges } from '@codemirror/language';
import { openSearchPanel } from '@codemirror/search';
import type { App } from '@/core/app';
import type { Command, Hotkey, Modifier } from '@/core/commands';
import type { MarkdownMode, MarkdownViewState } from './api';
import {
  cycleChecklist, cycleHeading, insertCallout, insertCodeBlock, insertFootnote, insertHorizontalRule, insertMarkdownLink, insertTable,
  insertWikilink, setHeading, toggleBlockquote, toggleList, toggleWrap,
} from './cm/formatting';
import { indentListItems, outdentListItems } from './cm/lists';
import { addProperty } from './live/header';
import { linkAt, openLinkFromEvent } from './live';
import { requestReplace } from './cm/searchPanel';
import { replaceHotkeys } from './replaceHotkeys';
import { platform } from '@/platform/platform';
import { markdownToHtml } from './render/render';
import type { EditorFeatureContext } from './view/context';

const hk = (spec: string): Hotkey => {
  const parts = spec.split('+');
  const key = parts.pop()!;
  return { modifiers: parts as Modifier[], key };
};

function editorCommand(app: App, id: string, name: string, run: (view: EditorView) => unknown, opts: { hotkeys?: string[]; icon?: string } = {}): Command {
  return {
    id: `editor:${id}`,
    name,
    icon: opts.icon,
    hotkeys: opts.hotkeys?.map(hk),
    check(checking) {
      const ed = app.workspace.activeEditor();
      if (!ed) return false;
      if (!checking) {
        run(ed.cm);
        ed.cm.focus();
      }
      return true;
    },
  };
}

const state = (cmd: StateCommand) => (v: EditorView) => cmd({ state: v.state, dispatch: v.dispatch });

function activeMarkdownLeaf(app: App) {
  const leaf = app.workspace.activeLeaf();
  return leaf && leaf.viewState().type === 'markdown' && leaf.viewState().file ? leaf : null;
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
  const ec = (id: string, name: string, run: (v: EditorView) => unknown, opts?: { hotkeys?: string[]; icon?: string }) => editorCommand(app, id, name, run, opts);
  const noteText = (): { path: string; text: string } | null => {
    const leaf = activeMarkdownLeaf(app);
    const path = leaf?.viewState().file;
    if (!path) return null;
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
    { id: 'editor:toggle-reading', name: 'Toggle reading view', icon: 'book-open', hotkeys: [hk('Mod+e')], check: setMode(app, (m) => (m === 'reading' ? app.settings.store.editor.defaultMode === 'reading' ? 'live' : app.settings.store.editor.defaultMode : 'reading')) },
    { id: 'editor:toggle-source', name: 'Toggle live preview and source mode', icon: 'code', check: setMode(app, (m) => (m === 'source' ? 'live' : 'source')) },
    { id: 'editor:set-mode-live', name: 'Switch to live preview', icon: 'pencil', hidden: true, check: setMode(app, () => 'live') },
    ec('toggle-bold', 'Toggle bold', state(toggleWrap('**')), { hotkeys: ['Mod+b'], icon: 'bold' }),
    ec('toggle-italic', 'Toggle italic', state(toggleWrap('*')), { hotkeys: ['Mod+i'], icon: 'italic' }),
    ec('toggle-strikethrough', 'Toggle strikethrough', state(toggleWrap('~~')), { hotkeys: ['Mod+Shift+x'], icon: 'strikethrough' }),
    ec('toggle-highlight', 'Toggle highlight', state(toggleWrap('==')), { hotkeys: ['Mod+Shift+h'], icon: 'highlighter' }),
    ec('toggle-code', 'Toggle inline code', state(toggleWrap('`')), { hotkeys: ['Mod+Shift+e'], icon: 'code' }),
    ec('toggle-math', 'Toggle inline math', state(toggleWrap('$')), { icon: 'sigma' }),
    ec('insert-codeblock', 'Insert code block', state(insertCodeBlock), { icon: 'square-code' }),
    ec('toggle-comment', 'Toggle comment', state(toggleWrap('%%')), { hotkeys: ['Mod+/'], icon: 'message-square' }),
    ec('insert-link', 'Insert Markdown link', state(insertMarkdownLink), { hotkeys: ['Mod+k'], icon: 'link' }),
    ec('insert-wikilink', 'Insert internal link', state(insertWikilink), { icon: 'link-2' }),
    ec('toggle-bullet-list', 'Toggle bullet list', state(toggleList('bullet')), { icon: 'list' }),
    ec('toggle-numbered-list', 'Toggle numbered list', state(toggleList('ordered')), { icon: 'list-ordered' }),
    ec('toggle-checklist', 'Toggle checklist', state(toggleList('task')), { icon: 'list-checks' }),
    ec('toggle-checklist-status', 'Toggle checkbox status', state(cycleChecklist), { hotkeys: ['Mod+l'], icon: 'square-check' }),
    ec('cycle-heading', 'Cycle heading level', state(cycleHeading), { icon: 'heading' }),
    ...[1, 2, 3, 4, 5, 6].map((n) => ec(`set-heading-${n}`, `Set heading ${n}`, state(setHeading(n)), { icon: `heading-${n}` })),
    ec('set-paragraph', 'Remove heading', state(setHeading(0)), { icon: 'pilcrow' }),
    ec('toggle-blockquote', 'Toggle blockquote', state(toggleBlockquote), { icon: 'quote' }),
    ec('insert-callout', 'Insert callout', state(insertCallout('note')), { icon: 'message-square-quote' }),
    ec('insert-table', 'Insert table', state(insertTable), { icon: 'table' }),
    ec('insert-hr', 'Insert horizontal rule', state(insertHorizontalRule), { icon: 'minus' }),
    ec('insert-footnote', 'Insert footnote', state(insertFootnote), { icon: 'superscript' }),
    ec('indent', 'Indent list', (v) => indentListItems(v) || indentMore(v), { hotkeys: ['Mod+]'], icon: 'indent' }),
    ec('outdent', 'Unindent list', (v) => outdentListItems(v) || indentLess(v), { hotkeys: ['Mod+['], icon: 'outdent' }),
    ec('move-line-up', 'Move line up', moveLineUp, { hotkeys: ['Alt+ArrowUp'], icon: 'arrow-up' }),
    ec('move-line-down', 'Move line down', moveLineDown, { hotkeys: ['Alt+ArrowDown'], icon: 'arrow-down' }),
    ec('duplicate-line', 'Duplicate line', copyLineDown, { hotkeys: ['Shift+Alt+ArrowDown'], icon: 'copy' }),
    ec('delete-line', 'Delete line', deleteLine, { hotkeys: ['Mod+Shift+k'], icon: 'trash-2' }),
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
    ec('add-property', 'Add file property', addProperty, { hotkeys: ['Mod+;'], icon: 'list-plus' }),
    ec('follow-link', 'Follow link under cursor', followLink('current'), { hotkeys: ['Alt+Enter'], icon: 'external-link' }),
    ec('follow-link-new-tab', 'Open link under cursor in new tab', followLink('tab'), { hotkeys: ['Mod+Alt+Enter'], icon: 'external-link' }),
    ec('follow-link-split', 'Open link under cursor to the right', followLink('split-right'), { icon: 'columns-2' }),
    ec('find', 'Search current file', (v) => openSearchPanel(v), { hotkeys: ['Mod+f'], icon: 'search' }),
    ec('replace', 'Search and replace in current file', (v) => {
      requestReplace(v);
      openSearchPanel(v);
    }, { hotkeys: replaceHotkeys(platform.isApple), icon: 'replace' }),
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
