/**
 * State shared by the frame modules: the stock editor, its graph and the event channel to the app.
 * `bridge.ts` fills it in once the editor exists; area modules (tables, page setup, exports and so on)
 * read it when the app calls them, never at import time.
 */
import type { FrameEvents } from '../protocol';

/* eslint-disable @typescript-eslint/no-explicit-any */
export const ctx = {
  ui: null as any,
  graph: null as any,
  port: null as MessagePort | null,
  /** True while a file loads or a page is switched for an export; model events are not edits then. */
  loading: false,
};

const queue: unknown[] = [];

export function emit<K extends keyof FrameEvents>(name: K, data: FrameEvents[K]): void {
  const msg = { t: 'event', name, data };
  if (ctx.port) ctx.port.postMessage(msg);
  else queue.push(msg);
}

/** Sends the events raised before the app connected. */
export function flushQueue(): void {
  for (const q of queue.splice(0)) ctx.port?.postMessage(q);
}

/** Shows another page for the length of a read (an export), then the page the user had. */
export function selectPageFor(page?: number): () => void {
  const ui = ctx.ui;
  const pages: any[] = ui.pages ?? [];
  if (page === undefined || !pages[page] || pages[page] === ui.currentPage) return () => {};
  const prev = ui.currentPage;
  ctx.loading = true;
  ui.selectPage(pages[page], true);
  ctx.loading = false;
  return () => {
    ctx.loading = true;
    ui.selectPage(prev, true);
    ctx.loading = false;
  };
}

/** Throws the app-facing error for edits while the diagram is read-only. */
export function requireEditable(): void {
  if (!ctx.graph.isEnabled()) throw new Error('The diagram is read-only.');
}

/** Throws when any cell is locked, directly or through its layer or a container. */
export function requireUnlocked(cells: readonly unknown[]): void {
  if (cells.some((cell) => cell && ctx.graph.isCellLocked(cell))) throw new Error('Unlock the shape or its layer to edit it.');
}
