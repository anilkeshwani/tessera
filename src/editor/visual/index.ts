import { EditorState, Prec, type Extension } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { cursorDocEnd, cursorDocStart, selectDocEnd, selectDocStart } from '@codemirror/commands';
import { ctxOf, visualBehavior } from '../live/context';
import { blockField } from './previewBlocks';
import { imageZoom, hoverPlugin, isModEvent, openLinkFromEvent, searchTag } from '../live';
import { inlinePreview } from './previewInline';
import { footnoteNumbers } from '../live/footnoteNumbers';
import { typedLinkLabels } from '../live/typedLinkLabels';
import { backlinksFooter } from '../live/backlinksFooter';
import { embedEditing } from '../embed/host';
import { caretFilter, deleteVisual, stepOverSyntax } from './caret';
import { createdAliases, markContinuation, markInput, pendingMarks, visualWrap, wikilinkAliasInput } from './marks';
import { indentVisualList, openingFence, paragraphBackspace, visualEnter } from './blocks';
import { editBlock, editLink, popup, referenceTarget, setPopup } from './popover';
import { focusToolbar, selectionToolbar } from './toolbar';
import { visualBlocks } from './widgets';
import { visualClipboard } from './clipboard';
import { insertCodeBlock } from '../cm/formatting';
import './visual.css';

export function visualEditing(): Extension {
  return [
    embedEditing(), blockField, footnoteNumbers, inlinePreview, typedLinkLabels, hoverPlugin, imageZoom, backlinksFooter,
    EditorView.editorAttributes.of({ class: 'is-live-preview' }),
    visualBehavior.of({
      wrap: visualWrap,
      block: visualBlocks(),
      command(id, view) {
        if (id === 'insert-link' || id === 'insert-wikilink') return editLink(view);
        if (id === 'show-markdown-line') return editBlock(view, undefined, true);
        if (id === 'insert-codeblock') {
          const pos = view.state.selection.main.from;
          insertCodeBlock(view);
          return editBlock(view, pos);
        }
        if (id === 'indent') return indentVisualList()(view);
        if (id === 'outdent') return indentVisualList(true)(view);
        return false;
      },
    }),
    pendingMarks, markContinuation, createdAliases, popup, selectionToolbar,
    caretFilter, wikilinkAliasInput, markInput,
    EditorView.atomicRanges.of((view) => view.state.field(blockField).decos),
    Prec.highest(visualClipboard),
    Prec.highest(keymap.of([
      { key: 'Ctrl-Home', run: cursorDocStart, shift: selectDocStart },
      { key: 'Ctrl-End', run: cursorDocEnd, shift: selectDocEnd },
      { key: 'ArrowRight', run: (v) => stepOverSyntax(v, 1), shift: (v) => stepOverSyntax(v, 1, true) },
      { key: 'ArrowLeft', run: (v) => stepOverSyntax(v, -1), shift: (v) => stepOverSyntax(v, -1, true) },
      { key: 'Backspace', run: (v) => paragraphBackspace(v) || deleteVisual(v, -1) },
      { key: 'Delete', run: (v) => deleteVisual(v, 1) },
      { key: 'Tab', run: indentVisualList(), shift: indentVisualList(true) },
      { key: 'Enter', run: (view) => {
        const pos = view.state.selection.main.head;
        const fence = openingFence(view.state);
        if (!visualEnter(view)) return false;
        if (fence) editBlock(view, pos);
        return true;
      } },
      { key: 'Alt-F10', run: focusToolbar },
      { key: 'Escape', run: (view) => {
        if (!view.state.field(popup)) return false;
        view.dispatch({ effects: setPopup.of(null) });
        return true;
      } },
    ])),
    EditorView.domEventHandlers({
      mousedown(event, view) {
        if (event.button !== 1 && (event.button !== 0 || !isModEvent(event))) return false;
        const target = event.target as HTMLElement;
        const app = ctxOf(view.state).app;
        if (!app) return false;
        const link = target.closest<HTMLElement>('.lp-link[data-href]');
        const tag = link ? null : target.closest<HTMLElement>('.lp-tag[data-tag]');
        if (!link && !tag) return false;
        event.preventDefault();
        if (link) openLinkFromEvent(app, link.dataset.href!, ctxOf(view.state).path(), event);
        else searchTag(app, tag!.dataset.tag!);
        return true;
      },
      contextmenu(event, view) {
        const app = ctxOf(view.state).app;
        const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
        if (!app || pos === null) return false;
        app.ui.menu([{ label: 'Edit as Markdown', icon: 'code', onClick: () => editBlock(view, pos) }], event);
        event.preventDefault();
        return true;
      },
      click(event, view) {
        const target = event.target as HTMLElement;
        const reference = target.closest<HTMLElement>('[data-link-ref]')?.dataset.linkRef;
        if (isModEvent(event) && reference) {
          const ctx = ctxOf(view.state);
          const href = referenceTarget(view.state, reference);
          if (ctx.app && href) openLinkFromEvent(ctx.app, href, ctx.path(), event);
          return true;
        }
        if (isModEvent(event) || event.button !== 0) return false;
        if (!target.closest('.lp-link')) return false;
        const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
        if (pos !== null) editLink(view, pos, false);
        return false;
      },
      dblclick(event, view) {
        if (!(event.target as HTMLElement).closest('.lp-math')) return false;
        const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
        return pos !== null && editBlock(view, pos);
      },
    }),
    EditorState.transactionFilter.of((tr) => {
      if (!tr.isUserEvent('input.type') || !tr.docChanged) return tr;
      const r = tr.newSelection.main;
      const line = tr.newDoc.lineAt(r.head);
      if (line.number === 1 && line.text === '---' && r.head === line.to) {
        return [tr, { changes: { from: line.from, to: line.to, insert: '\n---\n' }, selection: { anchor: 5 }, sequential: true }];
      }
      if (line.text !== '[] ' || r.head !== line.to) return tr;
      return [tr, { changes: { from: line.from, to: line.to, insert: '- [ ] ' }, selection: { anchor: line.from + 6 }, sequential: true }];
    }),
    EditorView.editorAttributes.of({ 'data-visual-ready': 'true' }),
    EditorView.contentAttributes.of({ 'data-visual': 'true' }),
  ];
}
