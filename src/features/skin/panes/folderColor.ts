/**
 * Behavior of `folderColor: on`. The explorer, tabs and leaves are startup code owned elsewhere, so
 * this module decorates their existing DOM hooks (`data-path`, `aria-expanded`, `data-leaf`) with
 * `data-glaze` attributes instead of changing them; `panes.css` draws from those attributes.
 * Everything it adds is removed again when the option turns off.
 */
import { createEffect, createRoot } from 'solid-js';
import type { App } from '@/core/app';
import type { MenuItem } from '@/ui/api';
import { wsOf } from '@/ui/shell/leafMenu';
import { folderColorIndex, GLAZE_COUNT, groupPositions, topFolder } from './glaze';
import { glazeAssignments, glazePins, pinGlaze, useFolderColors } from './folderColorState';

/** Names shown in the folder menu, in glaze order; they describe the default palette. */
export const GLAZE_NAMES = ['Blue', 'Green', 'Teal', 'Ochre', 'Red', 'Purple', 'Slate', 'Rose', 'Orange'] as const;

const ATTRS = ['data-glaze', 'data-glaze-pos', 'data-glaze-top'] as const;
/** Pause between looks for explorer and tab strips that are not in the document yet. */
const DISCOVER_MS = 1000;

function clearAttrs(root: ParentNode): void {
  for (const el of root.querySelectorAll('[data-glaze], [data-glaze-pos], [data-glaze-top]')) for (const a of ATTRS) el.removeAttribute(a);
}

function setAttr(el: Element, name: string, value: string | null): void {
  if (value === null) {
    if (el.hasAttribute(name)) el.removeAttribute(name);
  } else if (el.getAttribute(name) !== value) el.setAttribute(name, value);
}

/** Vertical offset of a virtual list row, read from its transform without forcing layout. */
function rowTop(wrapper: HTMLElement): number {
  const m = /translateY\(\s*(-?[\d.]+)px/.exec(wrapper.style.transform);
  return m ? parseFloat(m[1]) : 0;
}

/** Decorates one rendered slice of explorer rows: the real list or the sticky copies. */
function decorateSlice(wrappers: HTMLElement[], sizerHeight: number | null): void {
  const items = wrappers
    .map((w) => ({ w, row: w.querySelector<HTMLElement>('.fx-row[data-path]'), top: rowTop(w) }))
    .filter((x): x is { w: HTMLElement; row: HTMLElement; top: number } => !!x.row)
    .sort((a, b) => a.top - b.top);
  if (!items.length) return;
  const colors = glazeAssignments();
  const rows = items.map(({ row }) => ({ path: row.dataset.path!, isFolder: row.classList.contains('is-folder'), expanded: row.getAttribute('aria-expanded') === 'true' }));
  // Row height from the inline style, so scrolling never forces a layout here.
  const h = parseFloat(items[0].w.style.height) || 0;
  const before = sizerHeight !== null && items[0].top >= h + 1;
  const last = items[items.length - 1];
  const after = sizerHeight === null ? true : last.top + 2 * h < sizerHeight;
  const pos = groupPositions(rows, before, after);
  items.forEach(({ w, row }, i) => {
    const r = rows[i];
    const g = folderColorIndex(r.path, colors, r.isFolder);
    setAttr(row, 'data-glaze', g ? String(g) : null);
    setAttr(row, 'data-glaze-top', g && r.isFolder && r.path === topFolder(r.path, true) ? '' : null);
    setAttr(w, 'data-glaze', pos[i] ? String(g) : null);
    setAttr(w, 'data-glaze-pos', pos[i]);
  });
}

function decorateExplorer(fx: HTMLElement): void {
  const list = fx.querySelector<HTMLElement>('.fx-list');
  if (list) {
    const sizer = list.querySelector<HTMLElement>(':scope > .vlist-sizer');
    const wrappers = sizer ? [...sizer.querySelectorAll<HTMLElement>(':scope > .vlist-row')] : [];
    decorateSlice(wrappers, sizer ? parseFloat(sizer.style.height) || null : null);
  }
  const sticky = fx.querySelector<HTMLElement>('.fx-sticky');
  if (sticky) decorateSlice([...sticky.querySelectorAll<HTMLElement>('.fx-sticky-row')], null);
}

/** The file a leaf shows: a note's path, or the one path a diff tab is limited to. */
export function leafFile(vs: { file?: string | null; state?: Record<string, unknown> }): string | null {
  if (vs.file) return vs.file;
  const paths = (vs.state?.spec as { request?: { paths?: unknown } } | undefined)?.request?.paths;
  return Array.isArray(paths) && paths.length === 1 && typeof paths[0] === 'string' ? paths[0] : null;
}

function decorateLeaves(app: App): void {
  const ws = wsOf(app);
  const colors = glazeAssignments();
  for (const el of document.querySelectorAll<HTMLElement>('.ws-tab[data-leaf], .ws-leaf[data-leaf]')) {
    const vs = ws.getLeaf(el.dataset.leaf!)?.viewState();
    const file = vs ? leafFile(vs) : null;
    const g = file ? folderColorIndex(file, colors) : 0;
    setAttr(el, 'data-glaze', g ? String(g) : null);
  }
}

/** Folder color submenu for a single top-level folder. */
function folderMenu(app: App, paths: string[]): MenuItem[] {
  if (paths.length !== 1) return [];
  const p = paths[0];
  const entry = app.vault.get(p);
  if (!entry?.isFolder || p.includes('/')) return [];
  const pinned = glazePins()[p];
  const current = folderColorIndex(p, glazeAssignments(), true);
  const items: MenuItem[] = [
    { label: 'Automatic', checked: !pinned, onClick: () => pinGlaze(app, p, 0) },
    { type: 'separator' },
    ...GLAZE_NAMES.slice(0, GLAZE_COUNT).map((name, i): MenuItem => ({ label: name, checked: !!pinned && current === i + 1, onClick: () => pinGlaze(app, p, i + 1) })),
  ];
  return [{ label: 'Folder color', icon: 'palette', submenu: items }];
}

/** Turns the option's behavior on; the returned function undoes all of it. */
export function enableFolderColor(app: App): () => void {
  useFolderColors(app);
  const offs: (() => void)[] = [];
  const observed = new WeakSet<Element>();
  let explorers: HTMLElement[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;

  const explorerObserver = new MutationObserver((records) => {
    const roots = new Set<HTMLElement>();
    for (const r of records) {
      const fx = (r.target as Element).closest?.('.fx');
      if (fx instanceof HTMLElement) roots.add(fx);
    }
    for (const fx of roots) decorateExplorer(fx);
  });
  const tabObserver = new MutationObserver(() => decorateLeaves(app));

  const discover = () => {
    clearTimeout(timer);
    explorers = explorers.filter((e) => e.isConnected);
    for (const fx of document.querySelectorAll<HTMLElement>('.fx')) {
      if (observed.has(fx)) continue;
      observed.add(fx);
      explorers.push(fx);
      // Scrolling swaps rows in and out and moves them by transform; expanding flips aria-expanded.
      explorerObserver.observe(fx, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-path', 'aria-expanded', 'style'] });
      decorateExplorer(fx);
    }
    for (const strip of document.querySelectorAll('.ws-tabs')) {
      if (observed.has(strip)) continue;
      observed.add(strip);
      tabObserver.observe(strip, { childList: true });
    }
    decorateLeaves(app);
    // Panes and tab strips mount later or move between docks, so keep looking at a slow pace.
    timer = setTimeout(discover, DISCOVER_MS);
  };

  const disposeRoot = createRoot((dispose) => {
    createEffect(() => {
      app.workspace.activeFile();
      glazeAssignments();
      queueMicrotask(() => {
        decorateLeaves(app);
        for (const fx of explorers) decorateExplorer(fx);
      });
    });
    return dispose;
  });

  offs.push(wsOf(app).registerFileMenu((paths) => folderMenu(app, paths)));
  discover();

  return () => {
    clearTimeout(timer);
    explorerObserver.disconnect();
    tabObserver.disconnect();
    disposeRoot();
    for (const off of offs) off();
    clearAttrs(document);
  };
}
