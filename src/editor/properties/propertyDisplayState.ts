import type { App } from '@/core/app';
import { reconcile } from 'solid-js/store';

const DATA_KEY = 'properties-document-state';
const MAX_NOTES = 300;
interface DisplayState { notes: Record<string, boolean>; order: string[] }

export function propertiesCollapsed(app: App, path: string): boolean {
  const saved = app.settings.data<DisplayState>(DATA_KEY, { notes: {}, order: [] });
  // A plain property read subscribes to the key even before it exists; hasOwnProperty on the store proxy subscribes to nothing.
  const remembered = saved.notes[path];
  return typeof remembered === 'boolean' ? remembered : app.settings.store.editor.properties === 'collapsed';
}

export function rememberProperties(app: App, path: string, collapsed: boolean): void {
  const saved = app.settings.data<DisplayState>(DATA_KEY, { notes: {}, order: [] });
  const order = [...saved.order.filter((key) => key !== path), path].slice(-MAX_NOTES);
  const notes = Object.fromEntries(order.map((key) => [key, key === path ? collapsed : saved.notes[key]]));
  app.settings.set('data', DATA_KEY, reconcile({ notes, order }));
}
