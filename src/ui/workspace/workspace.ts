import { batch, createComputed, createMemo, createRoot, createSignal, type Accessor, type JSX } from 'solid-js';
import { createStore, reconcile, unwrap } from 'solid-js/store';
import type { App } from '@/core/app';
import type { EditorHandle } from '@/editor/api';
import { basename, extname, joinPath, isInside, stem } from '@/core/path';
import { parseLinktext } from '@/core/links';
import { dropStash, hasStash, stashKey } from '@/core/stashKey';
import { orderedRibbonItems } from '../shell/ribbonModel';
import type {
  HeaderItem, Leaf, MenuItem, OpenOptions, PaneDefinition, RibbonAction, SettingsTab, StatusBarItem, ViewDefinition, ViewHistory, ViewState, ViewStatus, Workspace,
} from '../api';
import {
  addTab, allTabs, clampSidebarWidth, findGroup, goBackHistory, goForwardHistory, group, groupOfTab, groups, moveTab, newId, parseLayout,
  pruneTabs, pushHistory, removeTab, setActiveTab, setSizes, splitWithTab, type Edge, type LayoutNode, type TabHistory,
} from './layout';

/** Resolves when the initial index is complete or has failed. */
async function indexSettled(metadata: App['metadata']): Promise<void> {
  if (metadata.initialIndexFailed) return;
  let off = () => {};
  await Promise.race([metadata.ready, new Promise<void>((done) => (off = metadata.on('failed', done)))]);
  off();
}

export const EMPTY_VIEW = 'empty';
export const UNSUPPORTED_VIEW = 'unsupported';

export interface SidebarState {
  open: boolean;
  width: number;
  /** Id of the shown pane. */
  active: string | null;
}

interface SavedLeaf {
  state: ViewState;
  pinned?: boolean;
}

/** Shape of `.tessera/workspace.json`. */
export interface SavedWorkspace {
  version: 1;
  main: LayoutNode;
  leaves: Record<string, SavedLeaf>;
  activeGroup: string | null;
  left: SidebarState;
  right: SidebarState;
  recent: string[];
  recentTimes?: Record<string, number>;
}

export class LeafImpl implements Leaf {
  readonly viewState: Accessor<ViewState>;
  private setVS: (v: ViewState) => void;
  readonly pinned: Accessor<boolean>;
  private setPinnedSig: (v: boolean) => void;
  readonly history: Accessor<TabHistory>;
  private setHistory: (h: TabHistory) => void;
  /**
   * Bumped when the tab shows something else (another file or view type). The view
   * component remounts on change. A rename keeps the key, so views must read the file path
   * from `viewState()` instead of caching it.
   */
  readonly viewKey: Accessor<number>;
  private setViewKey: (fn: (n: number) => number) => void;
  private editorSig: Accessor<EditorHandle | null>;
  private setEditorSig: (e: EditorHandle | null) => void;
  readonly peekFile: Accessor<string | null>;
  private setPeekSig: (p: string | null) => void;
  private viewHistory: Accessor<ViewHistory | null>;
  private setViewHistorySig: (h: ViewHistory | null) => void;

  constructor(private ws: WorkspaceImpl, readonly id: string, state: ViewState, pinned = false) {
    [this.viewState, this.setVS] = createSignal(state, { equals: false });
    [this.pinned, this.setPinnedSig] = createSignal(pinned);
    [this.history, this.setHistory] = createSignal<TabHistory>({ back: [], forward: [] });
    [this.viewKey, this.setViewKey] = createSignal(0);
    [this.editorSig, this.setEditorSig] = createSignal<EditorHandle | null>(null, { equals: false });
    [this.peekFile, this.setPeekSig] = createSignal<string | null>(null);
    [this.viewHistory, this.setViewHistorySig] = createSignal<ViewHistory | null>(null);
  }

  setViewHistory(h: ViewHistory): () => void {
    this.setViewHistorySig(h);
    return () => {
      if (this.viewHistory() === h) this.setViewHistorySig(null);
    };
  }

  setPeekFile(path: string | null): void {
    this.setPeekSig(path);
  }

  get editor(): EditorHandle | null {
    return this.editorSig();
  }
  set editor(e: EditorHandle | null) {
    this.setEditorSig(e);
  }

  readonly active: Accessor<boolean> = () => this.ws.activeLeafId() === this.id;

  setViewState(state: ViewState, opts?: { replace?: boolean }): void {
    const prev = this.viewState();
    const sameTarget = prev.type === state.type && prev.file === state.file;
    batch(() => {
      if (!opts?.replace && !sameTarget && prev.type !== EMPTY_VIEW) this.setHistory(pushHistory(this.history(), prev));
      if (!sameTarget) {
        this.setViewKey((n) => n + 1);
        this.setPeekSig(null);
      }
      this.setVS(state);
    });
    if (state.file && !sameTarget) this.ws.noteRecent(state.file);
    this.ws.scheduleSave();
  }

  /** Updates the state silently: no history, no remount. Used for renames. */
  replaceQuietly(state: ViewState): void {
    this.setVS(state);
    this.ws.scheduleSave();
  }

  patchState(patch: Record<string, unknown>): void {
    const vs = this.viewState();
    // Notifies readers (mode toggles must reach the view) but never remounts: remounts follow viewKey.
    this.setVS({ ...vs, state: { ...(vs.state ?? {}), ...patch } });
    this.ws.scheduleSave();
  }

  setPinned(pinned: boolean): void {
    this.setPinnedSig(pinned);
    this.ws.scheduleSave();
  }

  canGoBack(): boolean {
    return !!this.viewHistory()?.canGo(-1) || this.history().back.length > 0;
  }
  canGoForward(): boolean {
    return !!this.viewHistory()?.canGo(1) || this.history().forward.length > 0;
  }

  private travel(r: { history: TabHistory; state: ViewState } | null): void {
    if (!r) return;
    if (r.state.file && !this.ws.app.vault.exists(r.state.file)) {
      // Skip entries whose file is gone.
      this.setHistory(r.history);
      return;
    }
    batch(() => {
      this.setHistory(r.history);
      this.setViewKey((n) => n + 1);
      this.setPeekSig(null);
      this.setVS(r.state);
    });
    if (r.state.file) this.ws.noteRecent(r.state.file);
    this.ws.scheduleSave();
  }

  goBack(): void {
    const v = this.viewHistory();
    if (v?.canGo(-1)) return v.go(-1);
    this.travel(goBackHistory(this.history(), this.viewState()));
  }
  goForward(): void {
    const v = this.viewHistory();
    if (v?.canGo(1)) return v.go(1);
    this.travel(goForwardHistory(this.history(), this.viewState()));
  }
  close(): void {
    this.ws.closeLeaf(this);
  }
}

function registry<T extends { id?: string; type?: string }>() {
  const [list, setList] = createSignal<T[]>([]);
  const add = (item: T, key: (t: T) => string) => {
    setList((l) => [...l.filter((x) => key(x) !== key(item)), item]);
    return () => setList((l) => l.filter((x) => x !== item));
  };
  return { list, add };
}

const DEFAULT_SIDEBAR_W = 272;

export class WorkspaceImpl implements Workspace {
  app!: App;
  private views = registry<ViewDefinition>();
  private panes = registry<PaneDefinition>();
  private ribbon = registry<RibbonAction>();
  private status = registry<StatusBarItem>();
  private headerItems = registry<HeaderItem>();
  private settingsTabs = registry<SettingsTab>();
  private toolbars = registry<{ id: string; component: () => JSX.Element }>();
  private bottomPanels = registry<{ id: string; component: () => JSX.Element }>();
  private fileMenus = registry<{ id: string; fn: (paths: string[]) => MenuItem[] }>();

  readonly viewList = this.views.list;
  readonly paneList = this.panes.list;
  readonly ribbonList = this.ribbon.list;
  readonly statusList = this.status.list;
  readonly headerItemList = this.headerItems.list;
  readonly settingsTabList = this.settingsTabs.list;
  readonly mobileToolbars = this.toolbars.list;
  readonly bottomPanelList = this.bottomPanels.list;

  private leafMap = new Map<string, LeafImpl>();
  readonly layout: { root: LayoutNode };
  private setLayoutStore: (k: 'root', v: unknown) => void;
  readonly activeGroupId: Accessor<string | null>;
  private setActiveGroupId: (id: string | null) => void;
  readonly activeLeafId: Accessor<string | null>;
  readonly sidebars: { left: SidebarState; right: SidebarState };
  private setSidebars: (...a: unknown[]) => void;
  readonly recentFiles: Accessor<string[]>;
  private setRecent: (fn: (r: string[]) => string[]) => void;
  private recentTimes = new Map<string, number>();
  private recentClock = createSignal(0);
  recentOpenedAt(path: string): number | undefined {
    this.recentFiles();
    this.recentClock[0]();
    return this.recentTimes.get(path);
  }
  /** Notifies on every report, because the ribbon beside the sidebars can have changed along with it. */
  private windowWidth = createSignal(window.innerWidth, { equals: false });
  readonly isMobile: Accessor<boolean>;
  private setMobile: (v: boolean) => void;
  readonly leaves: Accessor<Leaf[]>;
  readonly activeLeaf: Accessor<Leaf | null>;
  readonly recentLeaves: Accessor<readonly Leaf[]>;
  readonly activeFile: Accessor<string | null>;
  readonly contextFile: Accessor<string | null>;
  readonly noteLeaf: Accessor<Leaf | null>;
  readonly activeEditor: Accessor<EditorHandle | null>;
  /** Bumped when the leaf set changes, since leafMap is not reactive. */
  private leafVersion: Accessor<number>;
  private bumpLeaves: () => void;
  /** Tabs whose view has not answered yet whether they may close. */
  private askedToClose = new Set<Leaf>();
  private closed: { state: ViewState; group: string; index: number }[] = [];
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private restored = false;
  private disposed = false;
  /** Counts layout changes and the last one a completed write covers; they differ while a save is owed. */
  private layoutRev = 0;
  private savedRev = 0;
  private named: Record<string, SavedWorkspace> = {};
  private disposeRoot!: () => void;
  private cleanups: (() => void)[] = [];
  /** Initial index progress, null once indexing is finished. Shown in the status bar. */
  readonly indexProgress = createSignal<{ done: number; total: number } | null>({ done: 0, total: 0 });
  /** Set by the shell for "switch vault". */
  onSwitchVault: (() => void) | null = null;
  /** Ask the file explorer to reveal and select a path. Set by the explorer pane. */
  revealInExplorer: ((path: string) => void) | null = null;
  selectedInExplorer?: () => string | undefined;
  /** True while the drawer or sheet stack should treat the next navigation as closing drawers. */
  readonly mobileDrawer: Accessor<'left' | 'right' | null>;
  readonly setMobileDrawer: (v: 'left' | 'right' | null) => void;

  constructor(mobileQuery: () => boolean) {
    const [layout, setLayout] = createStore<{ root: LayoutNode }>({ root: group() });
    this.layout = layout;
    this.setLayoutStore = setLayout as never;
    const [ag, setAg] = createSignal<string | null>(null);
    this.activeGroupId = ag;
    this.setActiveGroupId = setAg;
    const [sb, setSb] = createStore<{ left: SidebarState; right: SidebarState }>({
      left: { open: true, width: DEFAULT_SIDEBAR_W, active: null },
      right: { open: false, width: DEFAULT_SIDEBAR_W, active: null },
    });
    this.sidebars = sb;
    this.setSidebars = setSb as never;
    const [recent, setRecent] = createSignal<string[]>([]);
    this.recentFiles = recent;
    this.setRecent = setRecent;
    const [mobile, setMobile] = createSignal(mobileQuery());
    this.isMobile = mobile;
    this.setMobile = setMobile;
    const [lv, setLv] = createSignal(0);
    this.leafVersion = lv;
    this.bumpLeaves = () => setLv((n) => n + 1);
    const [drawer, setDrawer] = createSignal<'left' | 'right' | null>(null);
    this.mobileDrawer = drawer;
    this.setMobileDrawer = setDrawer;

    let leaves!: Accessor<Leaf[]>;
    let activeLeafId!: Accessor<string | null>;
    createRoot((dispose) => {
      this.disposeRoot = dispose;
      leaves = createMemo(() => {
        this.leafVersion();
        return allTabs(this.layout.root).map((id) => this.leafMap.get(id)).filter((l): l is LeafImpl => !!l);
      });
      activeLeafId = createMemo(() => {
        const gid = this.activeGroupId();
        const g = (gid && findGroup(this.layout.root, gid)) || groups(this.layout.root)[0];
        return g?.active ?? null;
      });
    });
    this.leaves = leaves;
    this.activeLeafId = activeLeafId;
    this.activeLeaf = () => {
      this.leafVersion();
      const id = this.activeLeafId();
      return (id && this.leafMap.get(id)) || null;
    };
    const [focusOrder, setFocusOrder] = createSignal<readonly Leaf[]>([]);
    this.recentLeaves = focusOrder;
    createRoot((dispose) => {
      this.cleanups.push(dispose);
      createComputed(() => {
        const open = new Set(leaves());
        const leaf = this.activeLeaf();
        setFocusOrder((before) => [...(leaf ? [leaf] : []), ...before.filter((l) => l !== leaf && open.has(l))]);
      });
    });
    this.activeFile = () => this.activeLeaf()?.viewState().file ?? null;
    this.noteLeaf = () => {
      const active = this.activeLeaf();
      if (!active || active.viewState().file || !this.keepsTab(active)) return active;
      const withFile = this.leaves().filter((l) => l.viewState().file && !this.keepsTab(l));
      // After a start with such a tab in front no note had the focus yet, and only a single one leaves no doubt.
      return this.recentLeaves().find((l) => withFile.includes(l)) ?? (withFile.length === 1 ? withFile[0] : active);
    };
    this.contextFile = () => {
      const leaf = this.noteLeaf();
      return leaf?.peekFile() ?? leaf?.viewState().file ?? null;
    };
    this.activeEditor = () => this.activeLeaf()?.editor ?? null;

    const mq = window.matchMedia('(max-width: 700px)');
    const onMq = () => this.setMobile(mobileQuery());
    mq.addEventListener('change', onMq);
    this.cleanups.push(() => mq.removeEventListener('change', onMq));
  }

  // Registration

  registerView(def: ViewDefinition): () => void {
    return this.views.add(def, (d) => d.type);
  }
  registerPane(def: PaneDefinition): () => void {
    return this.panes.add(def, (d) => d.id);
  }
  registerRibbonAction(action: RibbonAction): () => void {
    return this.ribbon.add(action, (a) => a.id);
  }
  registerStatusBarItem(item: StatusBarItem): () => void {
    return this.status.add(item, (i) => i.id);
  }
  registerHeaderItem(item: HeaderItem): () => void {
    return this.headerItems.add(item, (i) => i.id);
  }
  registerSettingsTab(tab: SettingsTab): () => void {
    return this.settingsTabs.add(tab, (t) => t.id);
  }
  registerMobileToolbar(component: () => JSX.Element): () => void {
    return this.toolbars.add({ id: newId('tb'), component }, (t) => t.id);
  }

  registerBottomPanel(component: () => JSX.Element): () => void {
    return this.bottomPanels.add({ id: newId('bp'), component }, (t) => t.id);
  }

  registerFileMenu(fn: (paths: string[]) => MenuItem[]): () => void {
    return this.fileMenus.add({ id: newId('fm'), fn }, (t) => t.id);
  }

  /** Items contributed by features for these paths. */
  fileMenuItems(paths: string[]): MenuItem[] {
    const out: MenuItem[] = [];
    for (const m of this.fileMenus.list()) {
      try {
        out.push(...m.fn(paths));
      } catch (err) {
        console.error('file menu contributor failed', err);
      }
    }
    return out;
  }

  viewDef(type: string): ViewDefinition | undefined {
    return this.views.list().find((v) => v.type === type);
  }

  /**
   * The view for a file. An extension with a dot ("drawio.svg") matches the end of `path` and wins
   * over the plain one ("svg"), so an editable diagram image opens in the diagram editor.
   */
  viewTypeForExt(ext: string, path?: string): string {
    const e = ext.toLowerCase();
    const views = this.views.list();
    if (path) {
      const name = path.toLowerCase();
      const compound = views.find((v) => v.extensions?.some((x) => x.includes('.') && name.endsWith('.' + x)));
      if (compound) return compound.type;
    }
    return views.find((v) => v.extensions?.includes(e))?.type ?? UNSUPPORTED_VIEW;
  }

  leafTitle(leaf: Leaf): string {
    const vs = leaf.viewState();
    const def = this.viewDef(vs.type);
    try {
      if (def?.title) return def.title(vs);
    } catch {
      // A view's title function must not break the tab strip.
    }
    if (vs.file) return extname(vs.file) === 'md' ? stem(vs.file) : basename(vs.file);
    if (vs.type === EMPTY_VIEW) return 'New tab';
    return vs.type.charAt(0).toUpperCase() + vs.type.slice(1);
  }

  leafIcon(leaf: Leaf): string {
    return this.viewDef(leaf.viewState().type)?.icon ?? 'file';
  }

  leafStatus(leaf: Leaf): ViewStatus | undefined {
    return this.viewDef(leaf.viewState().type)?.status?.(leaf);
  }

  // Leaves and groups

  getLeaf(id: string): LeafImpl | undefined {
    return this.leafMap.get(id);
  }

  private setRoot(root: LayoutNode): void {
    this.setLayoutStore('root', reconcile(root, { key: 'id', merge: false }));
    const gid = this.activeGroupId();
    if (!gid || !findGroup(this.layout.root, gid)) this.setActiveGroupId(groups(this.layout.root)[0]?.id ?? null);
    this.scheduleSave();
  }

  private root(): LayoutNode {
    return structuredClone(unwrap(this.layout.root));
  }

  activeGroup(): string {
    const gid = this.activeGroupId();
    if (gid && findGroup(this.layout.root, gid)) return gid;
    return groups(this.layout.root)[0].id;
  }

  createLeaf(state: ViewState, groupId = this.activeGroup(), index?: number, activate = true): LeafImpl {
    const leaf = new LeafImpl(this, newId('t'), state);
    this.leafMap.set(leaf.id, leaf);
    batch(() => {
      this.setRoot(addTab(this.root(), groupId, leaf.id, index, activate));
      if (activate) this.setActiveGroupId(groupId);
      this.bumpLeaves();
    });
    if (state.file) this.noteRecent(state.file);
    return leaf;
  }

  /** Index just right of the active tab in a group. */
  private afterActive(groupId: string): number | undefined {
    const g = findGroup(this.layout.root, groupId);
    if (!g || !g.active) return undefined;
    return g.tabs.indexOf(g.active) + 1;
  }

  newTab(state: ViewState = { type: EMPTY_VIEW }, groupId = this.activeGroup(), activate = true): LeafImpl {
    return this.createLeaf(state, groupId, this.afterActive(groupId), activate);
  }

  setActiveLeaf(leaf: Leaf): void {
    const g = groupOfTab(this.layout.root, leaf.id);
    if (!g) return;
    batch(() => {
      this.setActiveGroupId(g.id);
      if (g.active !== leaf.id) this.setRoot(setActiveTab(this.root(), leaf.id));
    });
    const f = leaf.viewState().file;
    if (f) this.noteRecent(f);
    this.scheduleSave();
  }

  setActiveGroup(id: string): void {
    if (this.activeGroupId() !== id && findGroup(this.layout.root, id)) {
      this.setActiveGroupId(id);
      this.scheduleSave();
    }
  }

  closeLeaf(leaf: Leaf, opts?: { silent?: boolean }): void {
    if (!opts?.silent && this.askedToClose.has(leaf)) return;
    const answer = (!opts?.silent && this.viewDef(leaf.viewState().type)?.canClose?.(leaf)) || true;
    if (answer === true) return this.removeLeaf(leaf, !opts?.silent);
    this.askedToClose.add(leaf);
    void answer.then((ok) => ok && this.removeLeaf(leaf, true)).finally(() => this.askedToClose.delete(leaf));
  }

  private removeLeaf(leaf: Leaf, reopenable: boolean): void {
    const g = groupOfTab(this.layout.root, leaf.id);
    if (!g) return;
    const vs = leaf.viewState();
    const automaticHome = vs.type === 'home' && vs.state?.automaticHome;
    if (automaticHome && this.leaves().length === 1 && this.app.settings.store.appearance.emptyWorkspace !== 'none') return;
    if (reopenable && vs.type !== EMPTY_VIEW && !automaticHome) {
      this.closed.push({ state: structuredClone(unwrap(vs)), group: g.id, index: g.tabs.indexOf(leaf.id) });
      if (this.closed.length > 30) this.closed.shift();
    }
    leaf.editor = null;
    this.leafMap.delete(leaf.id);
    batch(() => {
      this.setRoot(this.withHomeFallback(removeTab(this.root(), leaf.id)));
      this.bumpLeaves();
    });
  }

  private withHomeFallback(root: LayoutNode): LayoutNode {
    if (allTabs(root).length || this.app.settings.store.appearance.emptyWorkspace === 'none' || !this.viewDef('home')) return root;
    const home = new LeafImpl(this, newId('t'), { type: 'home', state: { automaticHome: true } });
    this.leafMap.set(home.id, home);
    return addTab(root, groups(root)[0].id, home.id);
  }

  syncEmptyWorkspace(): void {
    const leaves = this.leaves();
    if (!leaves.length) this.setRoot(this.withHomeFallback(this.root()));
    else if (leaves.length === 1 && !leaves[0].pinned() && leaves[0].viewState().state?.automaticHome && this.app.settings.store.appearance.emptyWorkspace === 'none') this.closeLeaf(leaves[0]);
  }

  closeOthers(leaf: Leaf): void {
    const g = groupOfTab(this.layout.root, leaf.id);
    if (!g) return;
    // Closing changes the live tab list.
    for (const id of [...g.tabs]) if (id !== leaf.id && !this.leafMap.get(id)?.pinned()) this.closeLeaf(this.leafMap.get(id)!);
  }

  closeToRight(leaf: Leaf): void {
    const g = groupOfTab(this.layout.root, leaf.id);
    if (!g) return;
    for (const id of g.tabs.slice(g.tabs.indexOf(leaf.id) + 1)) if (!this.leafMap.get(id)?.pinned()) this.closeLeaf(this.leafMap.get(id)!);
  }

  reopenClosed(): boolean {
    const c = this.closed.pop();
    if (!c) return false;
    if (c.state.file && !this.app.vault.exists(c.state.file)) return this.reopenClosed();
    const gid = findGroup(this.layout.root, c.group) ? c.group : this.activeGroup();
    this.createLeaf(c.state, gid, c.index);
    return true;
  }

  moveLeaf(leafId: string, toGroup: string, index?: number): void {
    batch(() => {
      this.setRoot(moveTab(this.root(), leafId, toGroup, index));
      this.setActiveGroupId(toGroup);
    });
  }

  splitLeaf(leafId: string, targetGroup: string, edge: Edge): void {
    batch(() => {
      const r = splitWithTab(this.root(), targetGroup, edge, leafId);
      this.setRoot(r.root);
      this.setActiveGroupId(r.groupId);
    });
  }

  /** Opens a copy of the leaf's view in a new group beside it. */
  splitActive(edge: Edge, leaf: Leaf | null = this.activeLeaf()): LeafImpl {
    const copy: ViewState = leaf ? structuredClone(unwrap(leaf.viewState())) : { type: EMPTY_VIEW };
    const state = this.viewDef(copy.type)?.splitState?.(copy) ?? copy;
    const fresh = new LeafImpl(this, newId('t'), state);
    this.leafMap.set(fresh.id, fresh);
    const g = leaf ? groupOfTab(this.layout.root, leaf.id)?.id ?? this.activeGroup() : this.activeGroup();
    batch(() => {
      const r = splitWithTab(this.root(), g, edge, fresh.id);
      this.setRoot(r.root);
      this.setActiveGroupId(r.groupId);
      this.bumpLeaves();
    });
    return fresh;
  }

  resizeSplit(splitId: string, sizes: number[]): void {
    this.setRoot(setSizes(this.root(), splitId, sizes));
  }

  groupLeaves(groupId: string): LeafImpl[] {
    this.leafVersion();
    const g = findGroup(this.layout.root, groupId);
    return (g?.tabs ?? []).map((id) => this.leafMap.get(id)).filter((l): l is LeafImpl => !!l);
  }

  /** Activates the tab `delta` positions away within the active group, wrapping. */
  cycleTab(delta: number): void {
    const g = findGroup(this.layout.root, this.activeGroup());
    if (!g || g.tabs.length < 2 || !g.active) return;
    const i = g.tabs.indexOf(g.active);
    const next = this.leafMap.get(g.tabs[(i + delta + g.tabs.length) % g.tabs.length]);
    if (next) this.setActiveLeaf(next);
  }

  /** 1-based tab index in the active group; 9 means the last tab. */
  goToTab(n: number): void {
    const g = findGroup(this.layout.root, this.activeGroup());
    if (!g || !g.tabs.length) return;
    const id = n >= 9 ? g.tabs[g.tabs.length - 1] : g.tabs[n - 1];
    const leaf = id && this.leafMap.get(id);
    if (leaf) this.setActiveLeaf(leaf);
  }

  // Opening

  targetLeaf(opts: OpenOptions | undefined, state: ViewState): LeafImpl {
    const target = opts?.target ?? 'current';
    const cur = this.activeLeaf() as LeafImpl | null;
    if (target === 'split-right' || target === 'split-down') {
      const fresh = this.splitActive(target === 'split-right' ? 'right' : 'bottom', null);
      fresh.setViewState(state, { replace: true });
      return fresh;
    }
    if (target === 'current' && cur && this.keepsTab(cur)) {
      const note = this.noteBeside(cur);
      if (!note) return this.targetLeaf({ ...opts, target: 'split-right' }, state);
      if (note.pinned()) return this.newTabBeside(note, state, opts);
      note.setViewState(state, { replace: note.viewState().type === EMPTY_VIEW });
      return note;
    }
    if (target === 'current' && cur && !cur.pinned()) {
      cur.setViewState(state);
      return cur;
    }
    if (cur && cur.viewState().type === EMPTY_VIEW && !cur.pinned()) {
      cur.setViewState(state, { replace: true });
      return cur;
    }
    return this.newTab(state, undefined, opts?.focus !== false);
  }

  private keepsTab(leaf: Leaf): boolean {
    return !!this.viewDef(leaf.viewState().type)?.keepsTab;
  }

  /** The tab with a file, or the empty one, that had the focus last. One in another group than `leaf` goes first, so that `leaf` stays in view. */
  private noteBeside(leaf: Leaf): LeafImpl | null {
    const own = groupOfTab(this.layout.root, leaf.id);
    const fits = [...new Set([...this.recentLeaves(), ...this.leaves()])].filter((l) => !this.keepsTab(l) && (l.viewState().file || l.viewState().type === EMPTY_VIEW));
    return ((fits.find((l) => groupOfTab(this.layout.root, l.id) !== own) ?? fits[0]) as LeafImpl | undefined) ?? null;
  }

  private newTabBeside(leaf: Leaf, state: ViewState, opts?: OpenOptions): LeafImpl {
    return this.newTab(state, groupOfTab(this.layout.root, leaf.id)?.id, opts?.focus !== false);
  }

  async openFile(path: string, opts?: OpenOptions): Promise<Leaf> {
    const entry = this.app.vault.get(path);
    const type = this.viewTypeForExt(entry?.ext ?? extname(path), path);
    return (await import('./navigationPolicy')).openWithPolicy(this, path, type, opts);
  }

  focusLeaf(leaf: Leaf, opts?: OpenOptions): void {
    if (opts?.focus === false) return;
    this.setActiveLeaf(leaf);
    if (this.isMobile()) this.setMobileDrawer(null);
  }

  /** Resolves link text to a vault path without relying on the metadata index being ready. */
  resolveLink(linkpath: string, sourcePath: string): string | null {
    try {
      const r = this.app.metadata.resolve(linkpath, sourcePath);
      if (r) return r;
    } catch {
      // Index not available yet: fall back to a direct lookup below.
    }
    const vault = this.app.vault;
    for (const p of [linkpath, `${linkpath}.md`]) {
      const e = vault.findCaseInsensitive(p);
      if (e && !e.isFolder) return e.path;
    }
    const name = basename(linkpath).toLowerCase();
    let best: string | null = null;
    for (const f of vault.files()) {
      if (f.name.toLowerCase() === name || (f.ext === 'md' && f.stem.toLowerCase() === name)) {
        if (!best || f.path.length < best.length) best = f.path;
      }
    }
    return best;
  }

  async openLink(linktext: string, sourcePath: string, opts?: OpenOptions): Promise<Leaf | null> {
    let parsed: { path: string; subpath: string };
    try {
      parsed = parseLinktext(linktext);
    } catch {
      const i = linktext.indexOf('#');
      parsed = i < 0 ? { path: linktext, subpath: '' } : { path: linktext.slice(0, i), subpath: linktext.slice(i) };
    }
    let target = parsed.path ? this.resolveLink(parsed.path, sourcePath) : sourcePath;
    if (!target && parsed.path) {
      // Aliases are known only once notes are indexed; creating a note sooner would take the link from its alias.
      await indexSettled(this.app.metadata);
      target = this.resolveLink(parsed.path, sourcePath);
    }
    opts = { origin: 'link', ...opts };
    const state = parsed.subpath ? { ...(opts.state ?? {}), subpath: parsed.subpath } : opts.state;
    if (target && this.app.vault.get(target)?.isFolder) {
      const { openFolderLink } = await import('./folderLinks');
      return openFolderLink(this.app, target, { ...opts, state });
    }
    if (target) return this.openFile(target, { ...opts, state });
    if (!parsed.path) return null;
    if (parsed.path.endsWith('/')) {
      this.app.ui.notice(`Folder not found: ${parsed.path}`);
      return null;
    }
    try {
      const entry = await this.app.files.createNote({ name: parsed.path.split('/').pop()!, folder: parsed.path.includes('/') ? parsed.path.slice(0, parsed.path.lastIndexOf('/')) : undefined, sourcePath });
      return this.openFile(entry.path, { ...opts, state });
    } catch (err) {
      this.app.ui.notice(`Could not create "${parsed.path}": ${(err as Error).message}`, { kind: 'error' });
      return null;
    }
  }

  openView(type: string, opts?: OpenOptions): Leaf {
    const state: ViewState = { type, state: opts?.state ? { ...opts.state } : undefined };
    if (!opts?.target || opts.target === 'current') {
      const existing = (this.leaves() as LeafImpl[]).find((l) => l.viewState().type === type && !l.viewState().file);
      if (existing) {
        if (opts?.state) existing.patchState(opts.state);
        this.focusLeaf(existing, opts);
        return existing;
      }
      const cur = this.activeLeaf();
      const beside = cur && this.keepsTab(cur) ? this.noteBeside(cur) : undefined;
      const leaf = beside ? this.newTabBeside(beside, state, opts) : this.targetLeaf({ ...opts, target: beside === null ? 'split-right' : 'tab' }, state);
      this.focusLeaf(leaf, opts);
      return leaf;
    }
    const leaf = this.targetLeaf(opts, state);
    this.focusLeaf(leaf, opts);
    return leaf;
  }

  leavesForFile(path: string): Leaf[] {
    return this.leaves().filter((l) => l.viewState().file === path);
  }

  noteRecent(path: string): void {
    const now = Date.now();
    const last = this.recentTimes.get(path);
    this.recentTimes.set(path, now);
    this.setRecent((r) => {
      if (r[0] === path) {
        if (!last || now - last >= 60_000) this.recentClock[1]((v) => v + 1);
        return r;
      }
      const next = [path, ...r.filter((p) => p !== path)];
      if (next.length > 50) this.recentTimes.delete(next.pop()!);
      return next;
    });
  }

  // Sidebars

  revealPane(id: string): void {
    const pane = this.panes.list().find((p) => p.id === id);
    if (!pane) return;
    this.setSidebars(pane.side, 'active', id);
    this.toggleSidebar(pane.side, true);
  }

  toggleSidebar(side: 'left' | 'right', open?: boolean): void {
    if (this.isMobile()) {
      const want = open ?? this.mobileDrawer() !== side;
      this.setMobileDrawer(want ? side : null);
      return;
    }
    const next = open ?? !this.sidebars[side].open;
    // A collapsing sidebar takes its focused control with it, which would leave focus on <body>.
    if (!next && this.sidebars[side].open && document.activeElement?.closest(`.ws-sidebar.is-${side}`)) this.activeEditor()?.focus();
    this.setSidebars(side, 'open', next);
    this.scheduleSave();
  }

  readonly sidebarOpen = (side: 'left' | 'right'): boolean => (this.isMobile() ? this.mobileDrawer() === side : this.sidebars[side].open);

  /** The width that a sidebar can take now, so that the main area keeps its minimum. Reactive. */
  fitSidebarWidth(side: 'left' | 'right', width: number): number {
    const { left, right } = this.sidebars;
    // The left one gets what the right one leaves as drawn, so that they do not both yield for the same space.
    const other = side === 'right' ? left.open && left.width : right.open && this.sidebarWidth('right');
    const windowWidth = this.windowWidth[0]();
    const ribbon = document.querySelector<HTMLElement>('.ws-ribbon')?.offsetWidth ?? 0;
    return clampSidebarWidth(width, windowWidth, ribbon + (other || 0));
  }

  /** The width a sidebar is drawn with. The chosen one is kept and returns when the window has room for it. Reactive. */
  sidebarWidth(side: 'left' | 'right'): number {
    return this.fitSidebarWidth(side, this.sidebars[side].width);
  }

  /** Called by the shell when the window changes its size. */
  setWindowWidth(width: number): void {
    this.windowWidth[1](width);
  }

  setSidebarWidth(side: 'left' | 'right', width: number): void {
    this.setSidebars(side, 'width', this.fitSidebarWidth(side, width));
    this.scheduleSave();
  }

  setSidebarPane(side: 'left' | 'right', id: string): void {
    this.setSidebars(side, 'active', id);
    this.scheduleSave();
  }

  sidePanes(side: 'left' | 'right'): PaneDefinition[] {
    return this.panes.list().filter((p) => p.side === side).sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
  }

  /** The pane a sidebar shows: the stored choice while it is still on that side, else the first. */
  shownPane(side: 'left' | 'right'): PaneDefinition | null {
    const panes = this.sidePanes(side);
    const active = panes.find((p) => p.id === this.sidebars[side].active);
    if (active) return active;
    if (side === 'left' && !this.isMobile()) {
      const { order, hidden } = this.app.settings.store.appearance.ribbonCustomization;
      const ordered = orderedRibbonItems(panes, order, (p) => `view:${p.id}`);
      return ordered.find((p) => !hidden.includes(`view:${p.id}`)) ?? ordered[0] ?? null;
    }
    return panes[0] ?? null;
  }

  // Vault events

  /** Keeps tabs and recents in step with renames and deletions. */
  attachVault(): void {
    const v = this.app.vault;
    this.cleanups.push(
      v.on('rename', (entry, oldPath) => {
        for (const leaf of this.leafMap.values()) {
          const f = leaf.viewState().file;
          if (f && isInside(f, oldPath)) leaf.replaceQuietly({ ...leaf.viewState(), file: entry.path + f.slice(oldPath.length) });
        }
        this.setRecent((r) => r.map((p) => {
          if (!isInside(p, oldPath)) return p;
          const dest = entry.path + p.slice(oldPath.length);
          const time = this.recentTimes.get(p);
          this.recentTimes.delete(p);
          if (time !== undefined) this.recentTimes.set(dest, time);
          return dest;
        }));
      }),
      v.on('delete', (entry, external) => {
        for (const leaf of [...this.leafMap.values()]) {
          const f = leaf.viewState().file;
          if (!f || !isInside(f, entry.path)) continue;
          if (external && v.retainOnExternalDelete?.(f)) continue;
          this.closeLeaf(leaf);
        }
        this.filterRecent((p) => !isInside(p, entry.path));
      }),
    );
  }

  // Persistence

  private filterRecent(keep: (path: string) => boolean): void {
    this.setRecent((r) => r.filter((p) => {
      if (keep(p)) return true;
      this.recentTimes.delete(p);
      return false;
    }));
  }

  private layoutFile(): string {
    return joinPath('.tessera', this.isMobile() ? 'workspace-mobile.json' : 'workspace.json');
  }

  serialize(): SavedWorkspace {
    const leaves: Record<string, SavedLeaf> = {};
    for (const id of allTabs(this.layout.root)) {
      const l = this.leafMap.get(id);
      if (l) leaves[id] = { state: structuredClone(unwrap(l.viewState())), pinned: l.pinned() || undefined };
    }
    return {
      version: 1,
      main: this.root(),
      leaves,
      activeGroup: this.activeGroupId(),
      left: { ...unwrap(this.sidebars.left) },
      right: { ...unwrap(this.sidebars.right) },
      recent: this.recentFiles().slice(0, 50),
      recentTimes: Object.fromEntries(this.recentTimes),
    };
  }

  /**
   * Replaces the whole layout with a saved one. Unknown views are dropped. Tabs and recents for
   * missing files are dropped too, unless `keepMissing` defers that to `dropMissing`.
   */
  apply(saved: SavedWorkspace, keepMissing = false): void {
    const parsed = parseLayout(saved.main) ?? group();
    const vault = this.app.vault;
    const present = (p: string) => keepMissing || vault.exists(p);
    this.leafMap.clear();
    for (const [id, s] of Object.entries(saved.leaves ?? {})) {
      if (!s?.state || typeof s.state.type !== 'string') continue;
      if (s.state.file && !present(s.state.file)) continue;
      if (!s.pinned && s.state.type === 'home' && s.state.state?.automaticHome && this.app.settings.store.appearance.emptyWorkspace === 'none') continue;
      this.leafMap.set(id, new LeafImpl(this, id, s.state, !!s.pinned));
    }
    const root = this.withHomeFallback(pruneTabs(parsed, new Set(this.leafMap.keys())));
    batch(() => {
      this.setRoot(root);
      this.setActiveGroupId(saved.activeGroup && findGroup(root, saved.activeGroup) ? saved.activeGroup : groups(root)[0].id);
      for (const side of ['left', 'right'] as const) {
        const s = saved[side];
        if (s && typeof s === 'object') {
          this.setSidebars(side, {
            open: typeof s.open === 'boolean' ? s.open : side === 'left',
            width: typeof s.width === 'number' ? Math.max(180, Math.min(640, s.width)) : DEFAULT_SIDEBAR_W,
            active: typeof s.active === 'string' ? s.active : null,
          });
        }
      }
      if (Array.isArray(saved.recent)) {
        const recent = saved.recent.filter((p) => typeof p === 'string' && present(p)).slice(0, 50);
        this.recentTimes.clear();
        for (const path of recent) {
          const time = saved.recentTimes?.[path];
          if (typeof time === 'number' && time > 0 && time <= 8.64e15) this.recentTimes.set(path, time);
        }
        this.setRecent(() => recent);
      }
      this.bumpLeaves();
    });
  }

  /** Closes tabs and drops recents whose file is not in the vault. */
  private dropMissing(): void {
    const v = this.app.vault;
    for (const leaf of [...this.leafMap.values()]) {
      const f = leaf.viewState().file;
      if (f && !v.exists(f) && !v.retainOnExternalDelete?.(f)) this.closeLeaf(leaf);
    }
    this.filterRecent((p) => v.exists(p));
    this.scheduleSave();
  }

  /** Loads the saved layout for this form factor, or sets up a fresh one. */
  async restore(): Promise<void> {
    const fs = this.app.fs;
    // A listing answered from cache may lack files created since it was saved, so tabs for files it
    // does not know stay open until the background check settles; a failed check closes nothing.
    const settled = fs.listingSettled?.() ?? null;
    let saved: SavedWorkspace | null = null;
    let mtime = 0;
    const file = this.layoutFile();
    const key = stashKey('layout', fs, file);
    // Only an unreadable file (a stat or read error) blocks the stash. A file that read but does not
    // parse is what our own interrupted write leaves behind, so it counts as absent.
    let fileOk = true;
    try {
      const st = await fs.stat(file);
      if (st) {
        const text = await fs.readText(file);
        try {
          saved = JSON.parse(text);
          mtime = st.mtime;
        } catch (err) {
          console.warn('workspace layout is truncated, starting fresh', err);
        }
      }
    } catch (err) {
      fileOk = false;
      console.warn('workspace layout is unreadable, starting fresh', err);
    }
    // A page that unloaded before its save finished left a newer copy in localStorage.
    let stashed = false;
    if (key && fileOk && hasStash(key)) {
      const fresh = (await import('@/core/pagehideStash')).takeStash<SavedWorkspace>(key, mtime, (ws) => ws.version === 1);
      if (fresh) [saved, stashed] = [fresh, true];
    }
    if (saved && saved.version === 1) this.apply(saved, !!settled);
    else {
      this.apply({ version: 1, main: group(), leaves: {}, activeGroup: null, left: { open: !this.isMobile(), width: DEFAULT_SIDEBAR_W, active: null }, right: { open: false, width: DEFAULT_SIDEBAR_W, active: null }, recent: [] });
    }
    try {
      if (await fs.stat('.tessera/workspaces.json')) {
        const raw = JSON.parse(await fs.readText('.tessera/workspaces.json'));
        if (raw && typeof raw.layouts === 'object') this.named = raw.layouts;
      }
    } catch (err) {
      console.warn('saved layouts are unreadable', err);
    }
    this.restored = true;
    if (stashed) this.scheduleSave();
    if (key) {
      void import('@/core/pagehideStash').then((m) => {
        if (!this.disposed) this.cleanups.push(m.installStash(() => key, () => this.layoutRev !== this.savedRev, () => this.serialize()));
      });
    }
    if (settled) void settled.then((ok) => ok && !this.disposed && this.dropMissing());
  }

  scheduleSave(): void {
    if (!this.restored) return;
    clearTimeout(this.saveTimer);
    this.layoutRev++;
    this.saveTimer = setTimeout(() => void this.flush(), 600);
  }

  async flush(): Promise<void> {
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    if (!this.restored) return;
    try {
      const rev = this.layoutRev;
      await this.app.fs.writeText(this.layoutFile(), JSON.stringify(this.serialize(), null, 1));
      this.savedRev = Math.max(this.savedRev, rev);
      const key = this.layoutRev === this.savedRev && stashKey('layout', this.app.fs, this.layoutFile());
      if (key) dropStash(key);
    } catch (err) {
      console.error('could not save workspace layout', err);
    }
  }

  saveLayout(name: string): void {
    this.named[name] = this.serialize();
    void this.saveNamed();
  }

  loadLayout(name: string): void {
    const l = this.named[name];
    if (l) {
      this.apply(structuredClone(l));
      this.scheduleSave();
    }
  }

  deleteLayout(name: string): void {
    delete this.named[name];
    void this.saveNamed();
  }

  layoutNames(): string[] {
    return Object.keys(this.named).sort((a, b) => a.localeCompare(b));
  }

  private async saveNamed(): Promise<void> {
    try {
      await this.app.fs.writeText('.tessera/workspaces.json', JSON.stringify({ layouts: this.named }, null, 1));
    } catch (err) {
      this.app.ui.notice(`Could not save layouts: ${(err as Error).message}`, { kind: 'error' });
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const c of this.cleanups) c();
    this.cleanups = [];
    this.disposeRoot();
  }
}
