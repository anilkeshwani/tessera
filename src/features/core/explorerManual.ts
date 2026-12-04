import type { App } from '@/core/app';
import { ExplorerOrder, placeNames, sortManual, stepNames } from '@/core/explorerOrder';
import { basename, dirname, isInside } from '@/core/path';
import type { VaultEntry } from '@/core/vault';
import { PATHS_MIME } from '@/ui/shell/Layout';
import type { ExplorerState } from './fileExplorer';
import { moveInto } from './fileActions';
import { sorter } from './explorerSort';

interface Plan {
  folder: string;
  place: { anchor: string | null; where: 'before' | 'after' } | null;
}

/**
 * Manual order of the file explorer: the stored order, per-folder sorted lists, and the drag and
 * keyboard moves that change it. Loaded on demand so the entry chunk carries none of it.
 */
const fallback = sorter('name-asc');

export class ManualOrder {
  readonly order: ExplorerOrder;
  private cache = new Map<string, { top: boolean; list: VaultEntry[] }>();
  private plan: Plan | null = null;
  private marked: HTMLElement | null = null;
  private markClass = '';
  private dragged: string[] = [];
  private offs: (() => void)[];

  constructor(private app: App, private host: ExplorerState) {
    this.order = new ExplorerOrder(app.fs);
    const drop = (...folders: string[]) => folders.forEach((f) => this.cache.delete(f));
    this.offs = [
      this.order.onChange((folders) => {
        drop(...folders);
        this.host.touch();
      }),
      app.vault.on('create', (e) => drop(dirname(e.path))),
      app.vault.on('rename', (e, old) => {
        drop(dirname(old), dirname(e.path));
        this.order.rename(old, e.path);
      }),
      app.vault.on('delete', (e) => {
        drop(dirname(e.path), e.path);
        this.order.remove(e.path);
      }),
      app.vault.on('loaded', () => this.cache.clear()),
    ];
    const flush = () => void this.order.flush();
    window.addEventListener('pagehide', flush);
    this.offs.push(() => window.removeEventListener('pagehide', flush));
    this.listen();
    this.offs.push(
      app.workspace.registerFileMenu((paths) => {
        const folder = paths.length === 1 ? paths[0] : null;
        if (folder === null || !app.vault.get(folder)?.isFolder) return [];
        return this.folderMenu(folder);
      }),
    );
    for (const dir of [-1, 1] as const) {
      this.offs.push(
        app.commands.register({
          id: `file-explorer:move-item-${dir < 0 ? 'up' : 'down'}`,
          name: `Move selected file or folder ${dir < 0 ? 'up' : 'down'} in manual order`,
          icon: dir < 0 ? 'arrow-up' : 'arrow-down',
          check: (checking) => (this.host.sort() === 'manual' && !!this.host.focused() ? (checking || this.move(dir), true) : false),
        }),
      );
    }
  }

  /** Menu items for a folder, `''` being the vault root: empty unless the explorer sorts manually. */
  folderMenu(folder: string): { label: string; icon: string; disabled: boolean; onClick: () => void }[] {
    if (this.host.sort() !== 'manual') return [];
    return [{ label: 'Reset manual order', icon: 'rotate-ccw', disabled: !this.order.has(folder), onClick: () => this.order.reset(folder) }];
  }

  /** `children` of `folder` in manual order. The result is cached until the folder changes. */
  sorted(folder: string, children: VaultEntry[]): VaultEntry[] {
    const top = this.app.settings.store.files.manualOrderNewItems === 'top';
    const hit = this.cache.get(folder);
    if (hit && hit.top === top && hit.list.length === children.length) return hit.list;
    const list = sortManual(children, this.order.get(folder), fallback, top);
    this.cache.set(folder, { top, list });
    return list;
  }

  private names(folder: string): string[] {
    return this.sorted(folder, this.app.vault.childrenOf(folder)).map((e) => e.name);
  }

  /** Moves the selected siblings of the focused item one place up or down. False when manual order is not active. */
  move(dir: -1 | 1): boolean {
    const f = this.host.focused();
    if (!f || this.host.sort() !== 'manual') return false;
    const folder = dirname(f);
    const picked = new Set([...this.host.selected()].filter((p) => dirname(p) === folder).map(basename).concat(basename(f)));
    const names = this.names(folder);
    const next = stepNames(names, picked, dir);
    if (next.some((n, i) => n !== names[i])) {
      this.order.set(folder, next);
      this.host.setScrollReq({ path: f, align: 'auto' });
    }
    return true;
  }

  /**
   * Drag, drop and key handling for manual mode. The listeners sit on the document in the capture
   * phase and stop the explorer's own handlers, so the explorer carries none of this code, and the
   * insertion line is set on the DOM, which keeps a drag-over from re-rendering the virtual list.
   */
  private listen(): void {
    const tree = (ev: Event) => (ev.target as Element | null)?.closest?.('.fx-tree') ?? null;
    const on = <K extends keyof DocumentEventMap>(type: K, fn: (ev: DocumentEventMap[K]) => void) => {
      document.addEventListener(type, fn, true);
      this.offs.push(() => document.removeEventListener(type, fn, true));
    };
    const mine = (ev: DragEvent) => this.host.sort() === 'manual' && !!tree(ev) && !!ev.dataTransfer && [...ev.dataTransfer.types].includes(PATHS_MIME);
    on('dragstart', (ev) => {
      const p = (ev.target as Element | null)?.closest?.<HTMLElement>('.fx-row')?.dataset.path;
      const sel = this.host.selected();
      if (p) this.dragged = sel.has(p) ? [...sel] : [p];
    });
    on('dragover', (ev) => {
      if (!mine(ev)) return;
      ev.preventDefault();
      ev.stopPropagation();
      ev.dataTransfer!.dropEffect = 'move';
      this.hover(ev, tree(ev)!);
    });
    on('drop', (ev) => {
      if (!mine(ev)) return;
      ev.preventDefault();
      ev.stopPropagation();
      void this.drop(this.dragged);
    });
    on('dragleave', (ev) => {
      if (!tree(ev)?.contains(ev.relatedTarget as Node | null)) this.endDrag();
    });
    on('dragend', () => this.endDrag());
    on('keydown', (ev) => {
      if (!ev.altKey || (ev.key !== 'ArrowUp' && ev.key !== 'ArrowDown') || !(ev.target as Element | null)?.closest?.('.fx-list')) return;
      if (this.move(ev.key === 'ArrowUp' ? -1 : 1)) {
        ev.preventDefault();
        ev.stopPropagation();
      }
    });
  }

  /** Works out where the drag would land and shows it: a highlighted folder row, or an insertion line on the row (`data-drop`). */
  private hover(ev: DragEvent, tree: Element): void {
    this.clearMark();
    this.plan = null;
    const rowEl = (ev.target as HTMLElement).closest<HTMLElement>('.fx-row');
    if (!rowEl) {
      this.plan = { folder: '', place: { anchor: null, where: 'before' } };
      this.mark(tree, 'is-drop-end');
      return;
    }
    const entry = this.app.vault.get(rowEl.dataset.path!);
    if (!entry) return;
    const r = rowEl.getBoundingClientRect();
    const f = r.height ? (ev.clientY - r.top) / r.height : 0.5;
    // A pinned copy of a folder in the sticky stack is only a target for moving into it.
    const sticky = !!rowEl.closest('.fx-sticky');
    const zone = entry.isFolder ? (sticky || (f >= 0.25 && f <= 0.75) ? 'into' : f < 0.25 ? 'before' : 'after') : f < 0.5 ? 'before' : 'after';
    const blocked = (folder: string) => this.dragged.some((p) => isInside(folder, p));
    if (zone === 'into') {
      if (blocked(entry.path)) return;
      this.plan = { folder: entry.path, place: null };
      this.mark(rowEl, 'is-drop-into');
      return;
    }
    if (zone === 'after' && entry.isFolder && this.host.expanded().has(entry.path)) {
      if (blocked(entry.path)) return;
      this.plan = { folder: entry.path, place: { anchor: this.names(entry.path)[0] ?? null, where: 'before' } };
      rowEl.dataset.drop = 'child';
    } else {
      const folder = dirname(entry.path);
      if (blocked(folder)) return;
      this.plan = { folder, place: { anchor: entry.name, where: zone } };
      rowEl.dataset.drop = zone;
    }
    this.marked = rowEl;
  }

  private mark(el: Element, cls: string): void {
    el.classList.add(cls);
    this.marked = el as HTMLElement;
    this.markClass = cls;
  }

  private clearMark(): void {
    if (this.marked) {
      delete this.marked.dataset.drop;
      if (this.markClass) this.marked.classList.remove(this.markClass);
    }
    this.marked = null;
    this.markClass = '';
  }

  /** Removes the insertion line and forgets the planned drop. */
  endDrag(): void {
    this.clearMark();
    this.plan = null;
  }

  /** Performs the planned drop: moves into the folder when it differs, then places the items in row order. */
  async drop(dragged: string[]): Promise<void> {
    const plan = this.plan;
    this.endDrag();
    if (!plan) return;
    const at = new Map(this.host.rows().map((r, i) => [r.entry.path, i]));
    const paths = [...dragged].sort((a, b) => (at.get(a) ?? 0) - (at.get(b) ?? 0));
    const roots = paths.filter((p) => !paths.some((q) => q !== p && isInside(p, q)));
    await moveInto(this.app, roots, plan.folder);
    if (!plan.place) return;
    // Items that could not move (a name clash) keep their old place.
    const moved = roots.filter((p) => dirname(p) === plan.folder || !this.app.vault.exists(p)).map(basename);
    if (!moved.length) return;
    this.order.set(plan.folder, placeNames(this.names(plan.folder), moved, plan.place.anchor, plan.place.where));
  }

  dispose(): void {
    this.offs.forEach((o) => o());
    this.order.dispose();
  }
}

/** Creates the manual order and loads the stored file. */
export async function createManualOrder(app: App, host: ExplorerState): Promise<ManualOrder> {
  const m = new ManualOrder(app, host);
  await m.order.load();
  return m;
}
