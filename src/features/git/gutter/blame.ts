import { StateEffect, StateField, type Extension } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view';
import type { GitBlameLine } from '@/platform/gitNative';
import { relativeDate } from '../history/format';

const NOT_COMMITTED = /^0+$/;

const setBlame = StateEffect.define<GitBlameLine[] | null>();

/** The blame of the saved file, or null while it is unknown or out of date. */
const blameField = StateField.define<GitBlameLine[] | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setBlame)) return e.value;
    // An edit shifts lines, so the old blame no longer lines up until the next read.
    return tr.docChanged ? null : value;
  },
});

class BlameWidget extends WidgetType {
  constructor(readonly text: string) {
    super();
  }
  eq(other: BlameWidget) {
    return other.text === this.text;
  }
  toDOM() {
    const el = document.createElement('span');
    el.className = 'cm-git-blame';
    el.textContent = this.text;
    return el;
  }
  ignoreEvent() {
    return true;
  }
}

export function blameText(line: GitBlameLine | undefined, nowMs = Date.now()): string | null {
  if (!line) return null;
  if (NOT_COMMITTED.test(line.hash)) return 'Not committed yet';
  return `${line.author}, ${relativeDate(line.date, nowMs)} · ${line.summary}`;
}

const blameDecorations = EditorView.decorations.compute([blameField, 'selection'], (state): DecorationSet => {
  const blame = state.field(blameField);
  if (!blame) return Decoration.none;
  const line = state.doc.lineAt(state.selection.main.head);
  const text = blameText(blame[line.number - 1]);
  if (!text) return Decoration.none;
  return Decoration.set([Decoration.widget({ widget: new BlameWidget(text), side: 1 }).range(line.to)]);
});

/** A quiet end-of-line annotation for the cursor line: author, relative date and summary. */
export function gitBlame(): Extension {
  return [blameField, blameDecorations];
}

export const setBlameLines = (lines: GitBlameLine[] | null) => setBlame.of(lines);
export const hasBlame = (view: EditorView) => !!view.state.field(blameField, false);
