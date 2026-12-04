import { StateEffect, StateField, type EditorState, type Extension, type Transaction } from '@codemirror/state';
import { Decoration, EditorView, gutter, GutterMarker, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { revertReplacement } from './hunkOps';
import { diffLines, hunkKind, splitLines, type HunkKind, type LineHunk } from './lineDiff';

/** Debounce between the last edit and the next line diff. */
export const GUTTER_DEBOUNCE_MS = 150;

/** A hunk positioned in the current document. `from` and `to` follow edits until the next diff. */
interface PlacedHunk {
  hunk: LineHunk;
  kind: HunkKind;
  from: number;
  to: number;
}

interface GutterData {
  /** Index text split into lines; null when the file has no index entry. */
  base: string[] | null;
  baseText: string | null;
  hunks: PlacedHunk[];
  /** The hunk whose peek is open, matched by its start lines. */
  peek: { oldStart: number; newStart: number } | null;
}

export interface GutterActions {
  /** Stages one hunk. Absent when staging a single hunk is not possible for this file. */
  stage?(hunk: LineHunk, base: string[], doc: string): void;
}

const setBase = StateEffect.define<string | null>();
const setHunks = StateEffect.define<LineHunk[]>();
const togglePeek = StateEffect.define<{ oldStart: number; newStart: number } | null>();

const place = (state: EditorState, h: LineHunk): PlacedHunk => {
  const doc = state.doc;
  const lines = doc.lines;
  const kind = hunkKind(h);
  if (kind === 'deleted') {
    const n = Math.min(lines, h.newStart + 1);
    const line = doc.line(Math.max(1, n));
    return { hunk: h, kind, from: line.from, to: line.from };
  }
  const first = doc.line(Math.min(lines, h.newStart + 1));
  const last = doc.line(Math.min(lines, h.newStart + h.newCount));
  return { hunk: h, kind, from: first.from, to: last.to };
};

const gutterField = StateField.define<GutterData>({
  create: () => ({ base: null, baseText: null, hunks: [], peek: null }),
  update(value, tr) {
    let next = value;
    if (tr.docChanged && next.hunks.length) {
      next = { ...next, hunks: next.hunks.map((p) => ({ ...p, from: tr.changes.mapPos(p.from, 1), to: Math.max(tr.changes.mapPos(p.from, 1), tr.changes.mapPos(p.to, -1)) })) };
    }
    for (const e of tr.effects) {
      if (e.is(setBase)) next = { ...next, baseText: e.value, base: e.value === null ? null : splitLines(e.value), hunks: e.value === null ? [] : next.hunks };
      else if (e.is(setHunks)) next = { ...next, hunks: e.value.map((h) => place(tr.state, h)) };
      else if (e.is(togglePeek)) next = { ...next, peek: e.value };
    }
    return next;
  },
});

class BarMarker extends GutterMarker {
  constructor(readonly kind: HunkKind) {
    super();
  }
  eq(other: BarMarker) {
    return other.kind === this.kind;
  }
  toDOM() {
    const el = document.createElement('span');
    el.className = `cm-git-bar cm-git-${this.kind}`;
    return el;
  }
}
class SpacerMarker extends GutterMarker {
  toDOM() {
    const el = document.createElement('span');
    el.className = 'cm-git-spacer';
    return el;
  }
}
const SPACER = new SpacerMarker();
const MARKERS: Record<HunkKind, BarMarker> = { added: new BarMarker('added'), modified: new BarMarker('modified'), deleted: new BarMarker('deleted') };

const KIND_LABEL: Record<HunkKind, string> = { added: 'Added lines', modified: 'Changed lines', deleted: 'Deleted lines' };

class PeekWidget extends WidgetType {
  constructor(
    readonly hunk: LineHunk,
    readonly base: string[],
    readonly actions: GutterActions,
    readonly canStage: boolean,
  ) {
    super();
  }
  eq(other: PeekWidget) {
    return other.hunk.oldStart === this.hunk.oldStart && other.hunk.oldCount === this.hunk.oldCount && other.hunk.newStart === this.hunk.newStart && other.hunk.newCount === this.hunk.newCount && other.canStage === this.canStage;
  }
  toDOM(view: EditorView) {
    const wrap = document.createElement('div');
    wrap.className = 'cm-git-peek-wrap';
    const box = document.createElement('div');
    box.className = 'cm-git-peek';
    wrap.append(box);
    const head = document.createElement('div');
    head.className = 'cm-git-peek-head';
    const title = document.createElement('span');
    title.className = 'cm-git-peek-title';
    title.textContent = KIND_LABEL[hunkKind(this.hunk)];
    head.append(title);
    const button = (label: string, run: () => void) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'cm-git-peek-btn';
      b.textContent = label;
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', run);
      head.append(b);
    };
    const close = () => view.dispatch({ effects: togglePeek.of(null) });
    if (this.canStage) {
      button('Stage change', () => {
        this.actions.stage?.(this.hunk, this.base, view.state.doc.toString());
        close();
      });
    }
    button('Revert change', () => {
      const r = revertReplacement(view.state.doc, this.base, this.hunk);
      view.dispatch({ changes: r, effects: togglePeek.of(null), userEvent: 'revert' });
    });
    button('Close', close);
    box.append(head);
    if (this.hunk.oldCount === 0) {
      const empty = document.createElement('div');
      empty.className = 'cm-git-peek-empty';
      empty.textContent = 'These lines are new. Nothing existed here in the index.';
      box.append(empty);
    } else {
      const pre = document.createElement('pre');
      pre.className = 'cm-git-peek-lines';
      for (const text of this.base.slice(this.hunk.oldStart, this.hunk.oldStart + this.hunk.oldCount)) {
        const line = document.createElement('div');
        line.className = 'cm-git-peek-line';
        line.textContent = text || ' ';
        pre.append(line);
      }
      box.append(pre);
    }
    return wrap;
  }
  ignoreEvent() {
    return true;
  }
}

const findHunk = (data: GutterData, pos: number): PlacedHunk | undefined => data.hunks.find((p) => (p.kind === 'deleted' ? pos === p.from : pos >= p.from && pos <= p.to));

function peekExtension(actions: GutterActions): Extension {
  return EditorView.decorations.compute([gutterField], (state): DecorationSet => {
    const data = state.field(gutterField);
    if (!data.peek || !data.base) return Decoration.none;
    const p = data.hunks.find((x) => x.hunk.oldStart === data.peek!.oldStart && x.hunk.newStart === data.peek!.newStart);
    if (!p) return Decoration.none;
    const pos = state.doc.lineAt(p.kind === 'deleted' ? p.from : p.to).to;
    const endsWithNewline = !!data.baseText?.endsWith('\n') && state.doc.line(state.doc.lines).length === 0;
    return Decoration.set([Decoration.widget({ widget: new PeekWidget(p.hunk, data.base, actions, !!actions.stage && endsWithNewline), block: true, side: 1 }).range(pos)]);
  });
}

/** Recomputes the hunks 150 ms after the last edit, and right away when the index text changes. */
const recompute = ViewPlugin.fromClass(
  class {
    timer: ReturnType<typeof setTimeout> | undefined;
    constructor(readonly view: EditorView) {
      this.schedule(0);
    }
    update(u: ViewUpdate) {
      if (u.transactions.some((tr) => tr.effects.some((e) => e.is(setBase)))) this.schedule(0);
      else if (u.docChanged) this.schedule(GUTTER_DEBOUNCE_MS);
    }
    schedule(ms: number) {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.run(), ms);
    }
    run() {
      const data = this.view.state.field(gutterField);
      const lines = data.base ? splitLines(this.view.state.doc.toString()) : null;
      const hunks = data.base && lines ? diffLines(data.base, lines) : [];
      this.view.dispatch({ effects: setHunks.of(hunks) });
    }
    destroy() {
      clearTimeout(this.timer);
    }
  },
);

/** The change-marker gutter: a thin bar per added, modified or deleted run of lines against the index text. */
export function gitGutter(actions: GutterActions = {}): Extension {
  return [
    gutterField,
    gutter({
      class: 'cm-git-gutter',
      lineMarker(view, line) {
        const p = findHunk(view.state.field(gutterField), line.from);
        return p ? MARKERS[p.kind] : null;
      },
      lineMarkerChange: (u) => u.docChanged || u.transactions.some((tr) => tr.effects.some((e) => e.is(setHunks))),
      initialSpacer: () => SPACER,
      domEventHandlers: {
        mousedown(view, line) {
          const data = view.state.field(gutterField);
          const p = findHunk(data, line.from);
          if (!p) return false;
          const same = data.peek?.oldStart === p.hunk.oldStart && data.peek?.newStart === p.hunk.newStart;
          view.dispatch({ effects: togglePeek.of(same ? null : { oldStart: p.hunk.oldStart, newStart: p.hunk.newStart }) });
          return true;
        },
      },
    }),
    peekExtension(actions),
    recompute,
  ];
}

/** Gives the gutter its index text (null when the file is not in the index). */
export const setGutterBase = (text: string | null) => setBase.of(text);

/** True when the transaction delivers a freshly computed hunk list. */
export const carriesHunks = (tr: Transaction): boolean => tr.effects.some((e) => e.is(setHunks));

export function gutterHunks(state: EditorState): LineHunk[] {
  return state.field(gutterField, false)?.hunks.map((p) => p.hunk) ?? [];
}
