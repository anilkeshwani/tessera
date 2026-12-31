import type { Accessor, JSX } from 'solid-js';
import type { EditorHandle } from '@/editor/api';

/** What a tab shows. Serialized into the saved workspace layout, so it must be plain JSON. */
export interface ViewState {
  /** Registered view type: "markdown", "image", "graph", "canvas", "empty" and so on. */
  type: string;
  /** Vault path, for views that show a file. */
  file?: string;
  /** View-specific state (mode, scroll position, filters). */
  state?: Record<string, unknown>;
}

/** One tab. */
/** Back and forward steps inside a view, such as jumps between places in one document. */
export interface ViewHistory {
  canGo(dir: -1 | 1): boolean;
  go(dir: -1 | 1): void;
}

export interface Leaf {
  readonly id: string;
  readonly viewState: Accessor<ViewState>;
  /** Replaces the view state. Pushes the previous state onto this tab's back history unless `replace` is set. */
  setViewState(state: ViewState, opts?: { replace?: boolean }): void;
  /** Shallow-merges into `viewState().state` without touching history. For scroll position and similar. */
  patchState(patch: Record<string, unknown>): void;
  readonly pinned: Accessor<boolean>;
  setPinned(pinned: boolean): void;
  /** True when this is the focused tab of the focused tab group. */
  readonly active: Accessor<boolean>;
  /** Back and forward take the view's own steps first, when it has set a history, then the tab's. */
  canGoBack(): boolean;
  canGoForward(): boolean;
  goBack(): void;
  goForward(): void;
  /**
   * Gives the mounted view the first back and forward steps. Returns a function that removes it;
   * the view calls it when it unmounts.
   */
  setViewHistory(h: ViewHistory): () => void;
  close(): void;
  /** Set by Markdown views while mounted in an editing mode. */
  editor: EditorHandle | null;
  /** A note shown inside this tab beside its view, such as a database's side peek. Cleared when the tab shows another file. */
  readonly peekFile: Accessor<string | null>;
  setPeekFile(path: string | null): void;
}

export interface ViewProps {
  leaf: Leaf;
}

export type ViewStatus = 'running' | 'attention';

export interface ViewDefinition {
  type: string;
  /** Lowercase file extensions this view opens by default. */
  extensions?: string[];
  /** Lucide icon name for the tab. */
  icon: string;
  /** Tab title. Defaults to the file stem or the view type. */
  title?: (state: ViewState) => string;
  component: (props: ViewProps) => JSX.Element;
  /** Extra items for the tab's "more options" menu. */
  menu?: (leaf: Leaf) => MenuItem[];
  /** Icon buttons shown in the view header, right-aligned, before "more options". Evaluated reactively. */
  actions?: (leaf: Leaf) => ViewAction[];
  /**
   * What is opened from this view leaves its tab alone: a file goes to the note tab focused last, preferring one
   * in another group, and without any note tab into a split on the right.
   */
  keepsTab?: boolean;
  /** View state of the tab that a split makes from one of this view. Without it the split shows a copy. */
  splitState?: (state: ViewState) => ViewState;
  /** Drawn as a dot on the tab's icon: work goes on in the view, or it waits for the user. Read reactively. */
  status?: (leaf: Leaf) => ViewStatus | undefined;
  /** Asked before the user closes a tab of this view. True closes it at once; a promise closes it when it resolves to true. */
  canClose?: (leaf: Leaf) => true | Promise<boolean>;
}

export interface ViewAction {
  icon: string;
  label: string;
  onClick: (ev: MouseEvent) => void;
  active?: boolean;
}

/** A panel in the left or right sidebar (file explorer, search, backlinks, outline). */
export interface PaneDefinition {
  id: string;
  title: string;
  icon: string;
  side: 'left' | 'right';
  /** Sort order within the sidebar's tab strip. Lower comes first. */
  order?: number;
  component: () => JSX.Element;
  /** A count for the ribbon's view button, read reactively; null or 0 shows none. */
  badge?: () => number | null;
  /** Work goes on in the pane, or it waits for the user. A narrow window then does not fold its sidebar. */
  status?: () => ViewStatus | undefined;
}

export interface RibbonAction {
  id: string;
  title: string;
  icon: string;
  order?: number;
  onClick: (ev: MouseEvent) => void;
}

export interface StatusBarItem {
  id: string;
  order?: number;
  component: () => JSX.Element;
}

/** A control a feature adds to a tab's header row, left of the view's action buttons. It renders for every tab: return nothing when it does not apply to `leaf`. */
export interface HeaderItem {
  id: string;
  order?: number;
  component: (props: { leaf: Leaf }) => JSX.Element;
}

export type MenuItem =
  | { type?: 'item'; label: string; /** Help text under the label. */ description?: string; icon?: string; hotkey?: string; checked?: boolean; disabled?: boolean; danger?: boolean; onClick?: () => void; submenu?: MenuItem[] }
  | { type: 'separator' };

export interface OpenOptions {
  /** Where to open. Default "current" reuses the active tab unless it is pinned. */
  target?: 'current' | 'tab' | 'split-right' | 'split-down' | 'window';
  /** Merged into the view state's `state`. */
  state?: Record<string, unknown>;
  /** Give the tab focus. Default true. */
  focus?: boolean;
  /**
   * Where the open comes from. A plain open ("current") from a "link" or the "explorer" follows the
   * matching "open in" setting; explicit targets ("tab", "split-right") ignore it.
   */
  origin?: 'link' | 'explorer';
}

export interface SettingsTab {
  id: string;
  title: string;
  icon?: string;
  /** "options" for built-in groups, "features" for feature settings. */
  section?: 'options' | 'features';
  order?: number;
  /** A count shown beside the nav item, with its spoken unit ("installed"); undefined shows nothing. */
  count?: () => { n: number; unit: string } | undefined;
  component: () => JSX.Element;
}

export interface SuggestOptions<T> {
  placeholder?: string;
  /** Returns the items to show for the current input. May be async. */
  items: (query: string) => T[] | Promise<T[]>;
  render: (item: T, query: string) => JSX.Element;
  onChoose: (item: T, ev: { mod: boolean; alt: boolean; shift: boolean }) => void;
  /** Footer hints such as "↵ to open". */
  instructions?: { key: string; label: string }[];
  emptyText?: string;
  initialQuery?: string;
}

export interface ModalHandle {
  close(): void;
}

/** Dialogs, menus and toasts. Implemented by the shell; available as `app.ui`. */
export interface UiApi {
  notice(message: string, opts?: { timeout?: number; kind?: 'info' | 'error' }): void;
  /** Opens a context menu at a pointer event or screen position. */
  menu(items: MenuItem[], at: MouseEvent | { x: number; y: number }): void;
  /** `cancelFocused` puts the keyboard focus on Cancel, for a question the user did not start, so a stray Enter declines. */
  confirm(opts: { title: string; message?: string; confirmLabel?: string; danger?: boolean; cancelFocused?: boolean }): Promise<boolean>;
  prompt(opts: { title: string; value?: string; placeholder?: string; confirmLabel?: string }): Promise<string | null>;
  /** Fuzzy picker dialog in the style of a command palette. */
  suggest<T>(opts: SuggestOptions<T>): ModalHandle;
  /** Arbitrary dialog content. */
  modal(opts: { title?: string; class?: string; content: (close: () => void) => JSX.Element }): ModalHandle;
  openSettings(tabId?: string): void;
}

/** Tabs, splits, sidebars and navigation. Available as `app.workspace`. */
export interface Workspace {
  registerView(def: ViewDefinition): () => void;
  registerPane(def: PaneDefinition): () => void;
  registerRibbonAction(action: RibbonAction): () => void;
  registerStatusBarItem(item: StatusBarItem): () => void;
  registerHeaderItem(item: HeaderItem): () => void;
  registerSettingsTab(tab: SettingsTab): () => void;

  /** Focused tab, or null when no tab is open. */
  readonly activeLeaf: Accessor<Leaf | null>;
  /** File shown by the focused tab. Stays on the last file while a sidebar has focus. */
  readonly activeFile: Accessor<string | null>;
  /** File the sidebar panes describe: the peeked note of `noteLeaf` when it has one, else its file. */
  readonly contextFile: Accessor<string | null>;
  /** The focused tab, or while that is a tab without a file that has `keepsTab`, the note tab focused last. */
  readonly noteLeaf: Accessor<Leaf | null>;
  /** Editor of the focused tab when it is a Markdown view in an editing mode. */
  readonly activeEditor: Accessor<EditorHandle | null>;
  /** All open tabs across groups. */
  readonly leaves: Accessor<Leaf[]>;
  /** Open tabs in the order they last had the focus, the latest first. Leaves out those not focused since the start. */
  readonly recentLeaves: Accessor<readonly Leaf[]>;
  /** Phone layout (drawers, bottom toolbar). True below ~700px width or on a phone. */
  readonly isMobile: Accessor<boolean>;

  /** Opens a vault file with the view registered for its extension. */
  openFile(path: string, opts?: OpenOptions): Promise<Leaf>;
  /**
   * Opens a link as written in a note ("Note#Heading", "folder/img.png"). Resolves it against
   * `sourcePath`; creates the note when it does not exist yet.
   */
  openLink(linktext: string, sourcePath: string, opts?: OpenOptions): Promise<Leaf | null>;
  /** Opens a non-file view such as the graph. Reuses an existing tab of that type unless `target` says otherwise. */
  openView(type: string, opts?: OpenOptions): Leaf;
  setActiveLeaf(leaf: Leaf): void;
  /** `silent`: the app itself closes the tab, so nothing is asked and "Reopen closed tab" does not bring it back. */
  closeLeaf(leaf: Leaf, opts?: { silent?: boolean }): void;
  /** Leaves currently showing a file. */
  leavesForFile(path: string): Leaf[];

  /** Shows a sidebar pane, expanding its sidebar when collapsed. */
  revealPane(id: string): void;
  toggleSidebar(side: 'left' | 'right', open?: boolean): void;
  readonly sidebarOpen: (side: 'left' | 'right') => boolean;

  /** Recently opened file paths, most recent first. Persisted with the layout. */
  readonly recentFiles: Accessor<string[]>;
  /** Last open time, in milliseconds since the epoch. Older layouts may lack it. */
  recentOpenedAt?(path: string): number | undefined;
  /** Shows a panel under the tab groups on the desktop layout. It draws its own resize handle and hides itself. */
  registerBottomPanel(component: () => JSX.Element): () => void;
  /**
   * Content for the phone toolbar that sits above the on-screen keyboard (the fixed
   * `#mobile-toolbar-slot`). Shown on the mobile layout while a Markdown editor is focused.
   */
  registerMobileToolbar(component: () => JSX.Element): () => void;
  /**
   * Adds items to the context menu of files and folders (file explorer, tab menus).
   * `paths` holds every selected path; the items appear above the delete entry.
   */
  registerFileMenu(fn: (paths: string[]) => MenuItem[]): () => void;

  /** Named layouts (the "workspaces" feature). */
  saveLayout(name: string): void;
  loadLayout(name: string): void;
  deleteLayout(name: string): void;
  layoutNames(): string[];
}
