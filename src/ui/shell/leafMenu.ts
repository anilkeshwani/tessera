import type { App } from '@/core/app';
import { hotkeyLabel } from '@/core/commands';
import type { Leaf, MenuItem } from '../api';
import type { WorkspaceImpl } from '../workspace/workspace';

export function wsOf(app: App): WorkspaceImpl {
  return app.workspace as WorkspaceImpl;
}

/** Hotkey label for a command, for menu hints. */
export function hk(app: App, id: string): string | undefined {
  const h = app.commands.hotkeysFor(id)[0];
  return h ? hotkeyLabel(h) : undefined;
}

export async function copyText(app: App, text: string, what = 'Copied'): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    app.ui.notice(what);
  } catch {
    app.ui.notice('Clipboard access was blocked', { kind: 'error' });
  }
}

/** Items for a tab's context menu and its "more options" menu. */
export function leafMenu(app: App, leaf: Leaf): MenuItem[] {
  const ws = wsOf(app);
  const vs = leaf.viewState();
  const def = ws.viewDef(vs.type);
  const file = vs.file;
  const items: MenuItem[] = [];
  let extra: MenuItem[] = [];
  try {
    extra = def?.menu?.(leaf) ?? [];
  } catch (err) {
    console.error('view menu failed', err);
  }
  if (extra.length) items.push(...extra, { type: 'separator' });
  if (file) {
    items.push(
      { label: 'Rename...', icon: 'pencil', hotkey: hk(app, 'app:rename-file'), onClick: () => app.commands.execute('app:rename-file') },
      { label: 'Move file to...', icon: 'folder-input', onClick: () => app.commands.execute('app:move-file') },
      { label: 'Reveal in file explorer', icon: 'folder-tree', onClick: () => ws.revealInExplorer?.(file) },
      { label: 'Copy path', icon: 'clipboard', onClick: () => void copyText(app, file, 'Path copied') },
      ...ws.fileMenuItems([file]),
      { type: 'separator' },
    );
  }
  items.push(
    { label: leaf.pinned() ? 'Unpin' : 'Pin', icon: leaf.pinned() ? 'pin-off' : 'pin', onClick: () => leaf.setPinned(!leaf.pinned()) },
    { label: 'Split right', icon: 'columns-2', hotkey: hk(app, 'workspace:split-right'), onClick: () => ws.splitActive('right', leaf) },
    { label: 'Split down', icon: 'rows-2', hotkey: hk(app, 'workspace:split-down'), onClick: () => ws.splitActive('bottom', leaf) },
    { type: 'separator' },
    { label: 'Close', icon: 'x', hotkey: hk(app, 'workspace:close'), onClick: () => ws.closeLeaf(leaf) },
    { label: 'Close others', onClick: () => ws.closeOthers(leaf) },
    { label: 'Close tabs to the right', onClick: () => ws.closeToRight(leaf) },
  );
  if (file) {
    items.push({ type: 'separator' }, { label: 'Delete file', icon: 'trash-2', danger: true, onClick: () => void app.files.delete(file) });
  }
  return items;
}
