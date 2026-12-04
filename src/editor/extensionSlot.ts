import { Compartment, type Extension } from '@codemirror/state';
import { EditorView, ViewPlugin } from '@codemirror/view';

/**
 * Lets features add CodeMirror extensions to every note editor, and behavior to every reading view,
 * of one app. Extensions live in one compartment per editor, so registering or disposing one
 * reconfigures the open editors and later editors start with the current set. Embed editors are left out.
 */

/** A reading view that a reading extension decorates. Elements stay the same for the life of the tab. */
export interface ReadingSurface {
  /** The `.md-view` element; its `data-mode` says whether reading view is showing. */
  root: HTMLElement;
  /** The scrolling element of reading view. */
  scroll: HTMLElement;
  /** The `.md-reading` column that holds the title, properties and rendered note. */
  page: HTMLElement;
  /** The `.md-rendered` element that sections render into. */
  host: HTMLElement;
  path(): string;
  /** The Markdown source last rendered. */
  text(): string;
  /** Switches the tab to live preview with the caret at the start of `line` (zero-based) or at `offset`. */
  editAt(target: { line: number } | { offset: number }): void;
}

export interface ReadingDecoration {
  /** Called after each render of the note and after the tab switches into reading view. */
  rendered?(): void;
  dispose(): void;
}

export type ReadingExtension = (surface: ReadingSurface) => ReadingDecoration;

interface Slot {
  editors: Set<() => Extension>;
  views: Set<EditorView>;
  readers: Set<ReadingExtension>;
  surfaces: Map<ReadingSurface, Map<ReadingExtension, ReadingDecoration>>;
}

const compartment = new Compartment();
const slots = new WeakMap<object, Slot>();

function slotOf(app: object): Slot {
  let s = slots.get(app);
  if (!s) slots.set(app, (s = { editors: new Set(), views: new Set(), readers: new Set(), surfaces: new Map() }));
  return s;
}

function current(s: Slot): Extension {
  return [...s.editors].map((make) => make());
}

function reconfigureAll(s: Slot): void {
  const ext = current(s);
  for (const v of s.views) v.dispatch({ effects: compartment.reconfigure(ext) });
}

/** Adds `make()` to every note editor of `app`, now and later. Returns the function that removes it. */
export function registerEditorExtension(app: object, make: () => Extension): () => void {
  const s = slotOf(app);
  s.editors.add(make);
  reconfigureAll(s);
  return () => {
    if (!s.editors.delete(make)) return;
    reconfigureAll(s);
  };
}

/** The slot's part of a note editor's configuration. */
export function editorExtensionSlot(app: object): Extension {
  const s = slotOf(app);
  return [
    compartment.of(current(s)),
    ViewPlugin.define((view) => {
      s.views.add(view);
      return { destroy: () => void s.views.delete(view) };
    }),
  ];
}

/** Runs `ext` on every reading view of `app`, now and later. Returns the function that removes it. */
export function registerReadingExtension(app: object, ext: ReadingExtension): () => void {
  const s = slotOf(app);
  s.readers.add(ext);
  for (const [surface, decos] of s.surfaces) {
    const d = ext(surface);
    decos.set(ext, d);
    d.rendered?.();
  }
  return () => {
    if (!s.readers.delete(ext)) return;
    for (const decos of s.surfaces.values()) {
      decos.get(ext)?.dispose();
      decos.delete(ext);
    }
  };
}

/** Called by the Markdown view: attaches the registered reading extensions to one tab. */
export function attachReadingSurface(app: object, surface: ReadingSurface): { rendered(): void; detach(): void } {
  const s = slotOf(app);
  const decos = new Map<ReadingExtension, ReadingDecoration>();
  for (const ext of s.readers) decos.set(ext, ext(surface));
  s.surfaces.set(surface, decos);
  return {
    rendered: () => {
      for (const d of decos.values()) d.rendered?.();
    },
    detach: () => {
      for (const d of decos.values()) d.dispose();
      decos.clear();
      s.surfaces.delete(surface);
    },
  };
}

