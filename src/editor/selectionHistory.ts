import type { EditorSelection, Text } from '@codemirror/state';
import { selectParentSyntax } from '@codemirror/commands';
import type { EditorView } from '@codemirror/view';

interface Step { before: EditorSelection; after: EditorSelection; doc: Text }

// Kept per view so shrink returns to the exact ranges expand started from.
const history = new WeakMap<EditorView, Step[]>();

export function expandSelection(view: EditorView): boolean {
  const before = view.state.selection;
  const steps = history.get(view) ?? [];
  const top = steps[steps.length - 1];
  if (!top || top.doc !== view.state.doc || !top.after.eq(before)) steps.length = 0;
  if (!selectParentSyntax(view)) return false;
  if (!view.state.selection.eq(before)) steps.push({ before, after: view.state.selection, doc: view.state.doc });
  history.set(view, steps);
  return true;
}

export function shrinkSelection(view: EditorView): boolean {
  const steps = history.get(view);
  const top = steps?.[steps.length - 1];
  if (!steps || !top || top.doc !== view.state.doc || !top.after.eq(view.state.selection)) {
    history.delete(view);
    return false;
  }
  steps.pop();
  view.dispatch({ selection: top.before, scrollIntoView: true, userEvent: 'select' });
  return true;
}
