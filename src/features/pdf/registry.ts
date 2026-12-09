import type { App } from '@/core/app';
import type { PdfController } from './controller';

export interface PdfTab {
  ctl: PdfController;
  openFind(): void;
  toggleLeft(): void;
  toggleRight(): void;
}

// Keyed by app identity, as every per-vault state is; a second window has its own app.
const tabs = new WeakMap<App, Map<string, PdfTab>>();

export function registerController(app: App, leafId: string, tab: PdfTab): () => void {
  let map = tabs.get(app);
  if (!map) tabs.set(app, (map = new Map()));
  map.set(leafId, tab);
  return () => {
    if (map!.get(leafId) === tab) map!.delete(leafId);
  };
}

/** The PDF tab that has focus, if any. */
export function activeTab(app: App): PdfTab | null {
  const leaf = app.workspace.activeLeaf();
  return (leaf && tabs.get(app)?.get(leaf.id)) ?? null;
}
