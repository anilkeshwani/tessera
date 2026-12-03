import type { App } from '@/core/app';
import { wsOf } from '@/ui/shell/leafMenu';
import type { BookmarkItem } from './tree';

export function iconForBookmark(item: BookmarkItem, open = false): string {
  switch (item.type) {
    case 'file':
      if (item.subpath?.startsWith('#^')) return 'hash';
      return item.subpath ? 'heading' : 'file-text';
    case 'folder': return 'folder';
    case 'search': return 'search';
    case 'graph': return 'network';
    case 'url': return 'globe';
    default: return open ? 'folder-open' : 'folder-closed';
  }
}

/** Opens the target of a bookmark. `where` follows `OpenOptions.target`. */
export function openBookmark(app: App, item: BookmarkItem, where: 'current' | 'tab' | 'split-right' = 'current'): void {
  switch (item.type) {
    case 'file':
      if (item.path) void app.workspace.openFile(item.path, { target: where, state: item.subpath ? { subpath: item.subpath } : undefined });
      break;
    case 'folder':
      if (item.path) wsOf(app).revealInExplorer?.(item.path);
      break;
    case 'search':
      if (item.query) {
        window.dispatchEvent(new CustomEvent('tessera:search', { detail: { query: item.query } }));
        app.workspace.revealPane('search');
      }
      break;
    case 'graph':
      app.workspace.openView('graph', { target: where === 'current' ? undefined : where });
      break;
    case 'url':
      if (item.url && /^https?:\/\//i.test(item.url)) window.open(item.url, '_blank', 'noopener,noreferrer');
      break;
  }
}
