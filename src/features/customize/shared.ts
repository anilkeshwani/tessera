import type { App } from '@/core/app';
import type { DirEntry, VaultFS } from '@/core/fs/VaultFS';
import { CONFIG_DIR } from '@/core/settings';

export const OBSIDIAN_DIR = '.obsidian';
export const THEMES_DIR = `${CONFIG_DIR}/themes`;
export const SNIPPETS_DIR = `${CONFIG_DIR}/snippets`;
export const PLUGINS_DIR = `${CONFIG_DIR}/plugins`;

/** Lists a folder's direct children, or nothing when the folder is missing or unreadable. */
export async function listEntries(fs: VaultFS, folder: string): Promise<DirEntry[]> {
  try {
    return await fs.list(folder);
  } catch {
    return [];
  }
}

export async function readOptional(fs: VaultFS, path: string): Promise<string | null> {
  try {
    if (!(await fs.stat(path))) return null;
    return await fs.readText(path);
  } catch {
    return null;
  }
}

export async function readJsonOptional(fs: VaultFS, path: string): Promise<unknown> {
  const text = await readOptional(fs, path);
  if (text === null) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** File and folder names that are safe to join into a vault path. */
export function isSafeName(name: string): boolean {
  return /^[^\\/:*?"<>|\x00-\x1f]+$/.test(name) && !name.startsWith('.') && name.trim() === name && name.length <= 100;
}

export function baseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

/** Reveals a vault folder in the OS file manager. Returns false where the platform cannot. */
export async function openFolder(app: App, folder: string): Promise<boolean> {
  const fs = app.fs as VaultFS & { reveal?: (p: string) => Promise<void> };
  if (!fs.absolutePath || !fs.reveal) return false;
  try {
    await fs.mkdir(folder);
    await fs.reveal(folder);
    return true;
  } catch (err) {
    app.ui.notice(`Could not open the folder: ${(err as Error).message}`, { kind: 'error' });
    return false;
  }
}

export function canOpenFolder(app: App): boolean {
  const fs = app.fs as VaultFS & { reveal?: unknown };
  return !!fs.absolutePath && typeof fs.reveal === 'function';
}

/**
 * Removes `@import` rules that point at remote URLs, so a stylesheet never triggers a network
 * request. Local `@import` rules are kept. Returns the removed URLs for a warning.
 */
export function stripRemoteImports(css: string): { css: string; removed: string[] } {
  const removed: string[] = [];
  const out = css.replace(/@import\s+(?:url\(\s*)?(?:"([^"]*)"|'([^']*)'|([^\s)"';]+))\s*\)?[^;]*;?/gi, (m, a, b, c) => {
    const url = (a ?? b ?? c ?? '').trim();
    if (/^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(url) || /^(?:https?|ftp|data):/i.test(url)) {
      removed.push(url);
      return `/* removed remote @import: ${url.replace(/\*\//g, '')} */`;
    }
    return m;
  });
  return { css: out, removed };
}

/** Names of custom properties a stylesheet declares ("--background-primary: ..."). */
export function declaredVars(css: string): Set<string> {
  const out = new Set<string>();
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const m of stripped.matchAll(/(--[\w-]+)\s*:/g)) out.add(m[1]);
  return out;
}

const ROOT_ID = 'tessera-custom-css';

/**
 * Container for the stylesheets this feature group injects. It sits at the end of `<body>`, so it
 * follows every `<head>` stylesheet (including lazy chunks that load later) in document order.
 * Child order: compat layer, theme, then snippets.
 */
export function ensureStyleRoot(): HTMLElement {
  let root = document.getElementById(ROOT_ID);
  if (!root) {
    root = document.createElement('div');
    root.id = ROOT_ID;
    root.hidden = true;
    root.style.display = 'none';
    document.body.append(root);
  }
  for (const id of ['tessera-compat', 'tessera-theme']) {
    if (!document.getElementById(id)) {
      const el = document.createElement('style');
      el.id = id;
      root.insertBefore(el, root.querySelector('style[data-snippet]'));
    }
  }
  return root;
}

export function removeFromStyleRoot(ids: string[], snippets: boolean): void {
  const root = document.getElementById(ROOT_ID);
  if (!root) return;
  for (const id of ids) root.querySelector(`#${id}`)?.remove();
  if (snippets) root.querySelectorAll('style[data-snippet]').forEach((e) => e.remove());
  if (!root.children.length) root.remove();
}

/** "Warm paper" to a stable key for storage: used for display only. */
export function titleCase(s: string): string {
  return s.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}
