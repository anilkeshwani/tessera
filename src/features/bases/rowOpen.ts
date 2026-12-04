import type { App } from '@/core/app';
import type { MenuItem } from '@/ui/api';

/**
 * Where a row opens. A plain click or Enter peeks; Cmd or Ctrl opens a new tab and Cmd-Alt opens to
 * the right, the same modifiers the file explorer uses.
 */
export type RowOpenTarget = 'peek' | 'tab' | 'split-right';

export function rowOpenTarget(e: { metaKey: boolean; ctrlKey: boolean; altKey: boolean }): RowOpenTarget {
  if (!(e.metaKey || e.ctrlKey)) return 'peek';
  return e.altKey ? 'split-right' : 'tab';
}

/** Opens `path` where `target` says. */
export function openRow(app: App, path: string, target: RowOpenTarget, peek: (path: string) => void): void {
  if (target === 'peek') peek(path);
  else void app.workspace.openFile(path, { target });
}

/** Shortcut text: the glyph form on macOS, the spelled form elsewhere. */
export function rowHotkeys(isMac: boolean) {
  return isMac
    ? { peek: '⇧↵', tab: '⌘↵', right: '⌘⌥↵', close: 'Esc' }
    : { peek: 'Shift+Enter', tab: 'Ctrl+Enter', right: 'Ctrl+Alt+Enter', close: 'Esc' };
}

/** A row's context menu: every way to open its page, with the labels the side peek's bar uses. */
export function rowOpenMenu(app: App, path: string, peek: (path: string) => void): MenuItem[] {
  const k = rowHotkeys(app.platform.isMac);
  return [
    { label: 'Open in side peek', icon: 'panel-right-open', hotkey: k.peek, onClick: () => peek(path) },
    { label: 'Open as page', icon: 'maximize-2', onClick: () => void app.workspace.openFile(path) },
    { label: 'Open in new tab', icon: 'external-link', hotkey: k.tab, onClick: () => void app.workspace.openFile(path, { target: 'tab' }) },
    { label: 'Open to the right', icon: 'columns-2', hotkey: k.right, onClick: () => void app.workspace.openFile(path, { target: 'split-right' }) },
  ];
}
