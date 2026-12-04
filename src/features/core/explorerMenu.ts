import type { App } from '@/core/app';
import { dirname } from '@/core/path';
import type { VaultEntry } from '@/core/vault';
import type { MenuItem } from '@/ui/api';
import type { UiImpl } from '@/ui/primitives/ui';
import { copyText, hk, wsOf } from '@/ui/shell/leafMenu';
import { deletePaths, duplicate, pickFolderAndMove, revealInOs } from './fileActions';
import { createFolderInline, newNoteHere, type ExplorerState } from './fileExplorer';
import { folderNoteMenu } from './folderNoteActions';

/** Shortcut text for a menu: the glyph form on macOS, the spelled form elsewhere. */
function hot(app: App, mac: string, other: string): string {
  return app.platform.isMac ? mac : other;
}

/** Groups, in order: open, create, change, features' items, copy and reveal, delete. */
function explorerMenu(app: App, st: ExplorerState, entry: VaultEntry): MenuItem[] {
  const sel = st.selected();
  const paths = sel.has(entry.path) && sel.size > 1 ? [...sel] : [entry.path];
  const multi = paths.length > 1;
  const folder = entry.isFolder ? entry.path : dirname(entry.path);
  const reveal = revealInOs(app, entry.path);
  const groups: MenuItem[][] = [];
  if (!entry.isFolder && !multi) {
    groups.push([
      { label: 'Open in new tab', icon: 'file-plus', hotkey: hot(app, '\u2318\u21b5', 'Ctrl+Enter'), onClick: () => void app.workspace.openFile(entry.path, { target: 'tab' }) },
      { label: 'Open to the right', icon: 'columns-2', hotkey: hot(app, '\u2318\u2325\u21b5', 'Ctrl+Alt+Enter'), onClick: () => void app.workspace.openFile(entry.path, { target: 'split-right' }) },
    ]);
  }
  if (!multi) {
    groups.push([
      { label: 'New note', icon: 'square-pen', onClick: () => void newNoteHere(app, st, folder) },
      { label: 'New folder', icon: 'folder-plus', onClick: () => void createFolderInline(app, st, folder) },
    ]);
    groups.push([
      { label: 'Rename', icon: 'pencil', hotkey: 'F2', onClick: () => st.setRenaming(entry.path) },
      { label: 'Duplicate', icon: 'copy', onClick: () => void duplicate(app, entry.path) },
      { label: 'Move to...', icon: 'folder-input', onClick: () => pickFolderAndMove(app, paths) },
    ]);
  } else {
    groups.push([{ label: `Move ${paths.length} items to...`, icon: 'folder-input', onClick: () => pickFolderAndMove(app, paths) }]);
  }
  groups.push(wsOf(app).fileMenuItems(paths));
  if (!multi) {
    const out: MenuItem[] = [{ label: 'Copy path', icon: 'clipboard', hotkey: hk(app, 'app:copy-path'), onClick: () => void copyText(app, entry.path, 'Path copied') }];
    if (reveal) out.push({ label: app.platform.isMac ? 'Reveal in Finder' : 'Show in system explorer', icon: 'external-link', hotkey: hk(app, 'app:reveal-in-finder'), onClick: reveal });
    groups.push(out);
  }
  groups.push([{ label: multi ? `Delete ${paths.length} items` : 'Delete', icon: 'trash-2', danger: true, hotkey: hot(app, '\u2318\u232b', 'Del'), onClick: () => void deletePaths(app, paths) }]);
  const items: MenuItem[] = [];
  for (const g of groups.filter((x) => x.length)) {
    if (items.length) items.push({ type: 'separator' });
    items.push(...g);
  }
  return items;
}

export async function showExplorerMenu(app: App, st: ExplorerState, entry: VaultEntry, at: MouseEvent | { x: number; y: number }) {
  if (at instanceof MouseEvent) at.preventDefault();
  if (!st.selected().has(entry.path)) st.select(entry.path, 'single');
  const items = explorerMenu(app, st, entry);
  if (entry.isFolder && st.selected().size === 1 && app.settings.store.files.folderNotes !== false) {
    items.unshift(...folderNoteMenu(app, entry.path), { type: 'separator' });
  }
  (app.ui as UiImpl).menu(items, at, entry.name);
}

