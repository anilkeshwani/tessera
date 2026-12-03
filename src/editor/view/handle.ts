import { EditorSelection } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { redo, undo } from '@codemirror/commands';
import type { EditorHandle, EditorPosition } from '../api';

/** EditorHandle over a CodeMirror view. Positions are clamped to the document. */
export function createEditorHandle(cm: EditorView, getPath: () => string): EditorHandle {
  const offsetToPos = (offset: number): EditorPosition => {
    const doc = cm.state.doc;
    const o = Math.max(0, Math.min(offset, doc.length));
    const line = doc.lineAt(o);
    return { line: line.number - 1, ch: o - line.from };
  };
  const posToOffset = (pos: EditorPosition): number => {
    const doc = cm.state.doc;
    const n = Math.max(1, Math.min(pos.line + 1, doc.lines));
    const line = doc.line(n);
    return line.from + Math.max(0, Math.min(pos.ch, line.length));
  };
  return {
    get path() {
      return getPath();
    },
    cm,
    getValue: () => cm.state.doc.toString(),
    setValue(text) {
      cm.dispatch({ changes: { from: 0, to: cm.state.doc.length, insert: text } });
    },
    getSelection: () => cm.state.sliceDoc(cm.state.selection.main.from, cm.state.selection.main.to),
    replaceSelection(text) {
      cm.dispatch(cm.state.replaceSelection(text), { scrollIntoView: true, userEvent: 'input' });
    },
    replaceRange(text, from, to) {
      const a = posToOffset(from);
      const b = to ? posToOffset(to) : a;
      cm.dispatch({ changes: { from: Math.min(a, b), to: Math.max(a, b), insert: text } });
    },
    getCursor(which = 'head') {
      const r = cm.state.selection.main;
      const off = which === 'from' ? r.from : which === 'to' ? r.to : which === 'anchor' ? r.anchor : r.head;
      return offsetToPos(off);
    },
    setCursor(pos) {
      cm.dispatch({ selection: EditorSelection.cursor(posToOffset(pos)), scrollIntoView: true });
    },
    setSelection(anchor, head) {
      cm.dispatch({ selection: EditorSelection.range(posToOffset(anchor), posToOffset(head ?? anchor)), scrollIntoView: true });
    },
    getLine: (line) => (line >= 0 && line < cm.state.doc.lines ? cm.state.doc.line(line + 1).text : ''),
    lineCount: () => cm.state.doc.lines,
    posToOffset,
    offsetToPos,
    scrollIntoView(pos, center) {
      cm.dispatch({ effects: EditorView.scrollIntoView(posToOffset(pos), { y: center ? 'center' : 'nearest' }) });
    },
    focus: () => cm.focus(),
    hasFocus: () => cm.hasFocus,
    undo: () => void undo(cm),
    redo: () => void redo(cm),
  };
}
