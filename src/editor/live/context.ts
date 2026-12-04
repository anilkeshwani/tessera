import { Facet, StateEffect, type EditorState, type Range, type StateCommand } from '@codemirror/state';
import type { Decoration, EditorView } from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';
import type { App } from '@/core/app';

/** What live preview needs from the outside world. Provided per editor through a facet. */
export interface LiveContext {
  app: App | null;
  /** Vault path of the note being edited. */
  path(): string;
  /** Resolved vault path of a link target (no subpath), or null when unresolved. */
  resolve(linkpath: string): string | null;
  properties(): 'visible' | 'collapsed' | 'hidden' | 'source';
  showInlineTitle(): boolean;
  /** Show the note's backlinks under it. */
  backlinksInDocument?(): boolean;
  /** Embeds open for editing around this editor: 0 (or absent) for a note's own editor. */
  embedDepth?: number;
  /** Paths of the notes whose editors contain this one, outermost first. */
  embedChain?: readonly string[];
  /** Called when an embed editor inside this one takes focus (with its view) or closes (null). */
  setNestedEditor?(view: import('@codemirror/view').EditorView | null, path: string): void;
}

const NULL_CONTEXT: LiveContext = {
  app: null,
  path: () => '',
  resolve: () => '',
  properties: () => 'visible',
  showInlineTitle: () => false,
};

export const liveContext = Facet.define<LiveContext, LiveContext>({
  combine: (values) => values[0] ?? NULL_CONTEXT,
});

/** Signals that something outside the document (settings, file name, resolved links) changed. */
export const refreshLive = StateEffect.define<null>();

export const visualMode = Facet.define<boolean, boolean>({ combine: (values) => values.some(Boolean) });

export interface VisualBehavior {
  wrap(open: string, close: string): StateCommand;
  command(id: string, view: EditorView): boolean;
  block(state: EditorState, node: SyntaxNode): Range<Decoration> | null;
}

/** Optional behavior supplied by the visual editor's lazy module. */
export const visualBehavior = Facet.define<VisualBehavior, VisualBehavior | null>({ combine: (values) => values[0] ?? null });

export function ctxOf(state: EditorState): LiveContext {
  return state.facet(liveContext);
}

/** True when any selection range touches [from, to], ends included. */
export function touches(state: EditorState, from: number, to: number): boolean {
  for (const r of state.selection.ranges) if (r.from <= to && r.to >= from) return true;
  return false;
}

/** True when any selection range overlaps the lines spanned by [from, to]. */
export function touchesLines(state: EditorState, from: number, to: number): boolean {
  const a = state.doc.lineAt(from).from;
  const b = state.doc.lineAt(to).to;
  return touches(state, a, b);
}
