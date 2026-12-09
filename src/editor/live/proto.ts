// Spike prototypes for stable live preview (docs/spikes/STABLE_LIVE_PREVIEW_PROPOSALS.md).
// Not for merge. Enabled only by the `?lpProto=` query flag, a comma-separated list of:
//   reserve  paired marks stay in the flow at full width, invisible until revealed
//   dim      paired marks stay in the flow at full width, faint at rest
//   narrow   paired marks stay in the flow at reduced size, invisible until revealed
//   bigreveal  with narrow, revealed marks draw at full size without changing layout
//   float    revealed marks and link payloads draw outside the text flow
//   chip     links and wikilinks fold their hidden payload into a small chip; Alt+Enter or a click expands it
import { Facet, StateEffect, StateField, type Extension } from '@codemirror/state';
import { EditorView, WidgetType, keymap } from '@codemirror/view';

export const liveProto = Facet.define<string, ReadonlySet<string>>({
  combine: (values) => new Set(values.flatMap((v) => v.split(',')).map((v) => v.trim()).filter(Boolean)),
});

export const expandLink = StateEffect.define<number | null>();

/** Start offset of the link whose payload the user expanded, or null. */
export const expandedLink = StateField.define<number | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(expandLink)) return e.value;
    if (value === null) return null;
    const mapped = tr.changes.mapPos(value);
    // Leaving the line folds the payload again.
    return tr.state.doc.lineAt(tr.state.selection.main.head).number === tr.state.doc.lineAt(mapped).number ? mapped : null;
  },
});

export class ChipWidget extends WidgetType {
  constructor(readonly linkFrom: number, readonly title: string, readonly caretAt: number) {
    super();
  }
  eq(o: ChipWidget): boolean {
    return o.linkFrom === this.linkFrom && o.title === this.title && o.caretAt === this.caretAt;
  }
  toDOM(): HTMLElement {
    const el = document.createElement('span');
    el.className = 'lp-proto-chip-widget';
    el.dataset.linkFrom = String(this.linkFrom);
    el.dataset.caretAt = String(this.caretAt);
    el.title = this.title;
    el.setAttribute('aria-label', `Link target ${this.title}. Alt+Enter to edit`);
    el.textContent = '↗';
    return el;
  }
  ignoreEvent(): boolean {
    return false;
  }
}

function protoFromLocation(): string {
  try {
    return new URLSearchParams(globalThis.location?.search ?? '').get('lpProto') ?? '';
  } catch {
    return '';
  }
}

/** Expands the folded link payload under the caret into Markdown source. */
function expandAtCaret(view: EditorView): boolean {
  const head = view.state.selection.main.head;
  const chip = view.contentDOM.querySelectorAll<HTMLElement>('.lp-proto-chip-widget');
  for (const el of chip) {
    const from = Number(el.dataset.linkFrom);
    const line = view.state.doc.lineAt(head);
    if (from >= line.from && from <= line.to) {
      view.dispatch({ effects: expandLink.of(from) });
      return true;
    }
  }
  return false;
}

export function liveProtoExtension(): Extension {
  const proto = protoFromLocation();
  if (!proto) return [];
  const names = proto.split(',').map((p) => p.trim()).filter(Boolean);
  return [
    liveProto.of(proto),
    expandedLink,
    keymap.of([{ key: 'Alt-Enter', run: expandAtCaret }]),
    EditorView.editorAttributes.of({ class: names.map((n) => `lp-proto-${n}`).join(' ') }),
    EditorView.domEventHandlers({
      mousedown(e, view) {
        const chip = (e.target as HTMLElement).closest<HTMLElement>('.lp-proto-chip-widget');
        if (!chip) return false;
        e.preventDefault();
        const from = Number(chip.dataset.linkFrom);
        view.dispatch({ effects: expandLink.of(from), selection: { anchor: Number(chip.dataset.caretAt) } });
        return true;
      },
    }),
  ];
}
