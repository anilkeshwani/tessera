import type { App } from '@/core/app';
import type { DocRegistry } from './registry';

// Per App, like the property type store, so bulk edits from lazy features reach open notes.
const registries = new WeakMap<App, DocRegistry>();

/** Registers (or with null, removes) the open-document registry of `app`'s Markdown editor. */
export function setOpenDocs(app: App, docs: DocRegistry | null): void {
  if (docs) registries.set(app, docs);
  else registries.delete(app);
}

/** The registry of notes open in an editor, when the Markdown editor is running. */
export function openDocs(app: App): DocRegistry | undefined {
  return registries.get(app);
}
