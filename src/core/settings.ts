import { createSignal, type Accessor } from 'solid-js';
import { createStore, reconcile, unwrap, type SetStoreFunction } from 'solid-js/store';
import { vaultCacheName } from './fs/cacheName';
import type { VaultFS } from './fs/VaultFS';
import type { SkinLayout } from './skin/layout';
import { MOSAIC_THEME } from './skin/mosaic';
import type { TrashMode } from './vault';

declare const __SHELL__: 'web' | 'electron' | 'capacitor';

export type OpenIn = 'current' | 'tab' | 'tab-background';

export interface RibbonCustomization {
  order: string[];
  hidden: string[];
  showSidebarToggle: boolean;
}

export function parseRibbonCustomization(value: unknown): RibbonCustomization {
  const v = value as Partial<RibbonCustomization> | null;
  const ids = (a: unknown): string[] => Array.isArray(a) ? [...new Set(a.filter((id): id is string => typeof id === 'string' && /^(graph|view:.+|action:.+)$/.test(id)))] : [];
  return { order: ids(v?.order), hidden: ids(v?.hidden), showSidebarToggle: v?.showSidebarToggle === true };
}

export interface Settings {
  appearance: {
    theme: 'system' | 'light' | 'dark';
    /**
     * Explicit accent as a hex color, e.g. "#7c5cff". Empty means the theme supplies the accent.
     * "#6c5ce7", the former default, is also treated as unset so old settings files follow themes.
     */
    accent: string;
    /** Base font size in px for note text. */
    fontSize: number;
    /** CSS font-family list for the interface. Empty means the theme or system default. */
    interfaceFont: string;
    /** Same for note text in editing and reading views. */
    textFont: string;
    /** Same for code. */
    monoFont: string;
    /** Programming ligatures in monospace text, for fonts that have them (Fira Code, JetBrains Mono). */
    monoLigatures: boolean;
    /** Active theme: "" for the default, "builtin:<id>", "<name>" from `.tessera/themes` or "obsidian:<name>". */
    themeName: string;
    /**
     * The scheme the active theme forces, when it has only one. Kept by the theme controller so the
     * startup path can pick the scheme without the theme catalog. Missing means the theme has both.
     */
    forcedMode?: 'light' | 'dark';
    /**
     * The user's layout overrides, on top of the theme's layout. Untrusted on load: readers pass it
     * through `parseLayout` or `mergeLayout`. Missing means none; left out of DEFAULT_SETTINGS to keep
     * the entry chunk small.
     */
    layout?: Partial<SkinLayout>;
    /** Enabled CSS snippets: "<name>" from `.tessera/snippets` or "obsidian:<name>". */
    snippets: string[];
    readableLineLength: boolean;
    showInlineTitle: boolean;
    showRibbon: boolean;
    ribbonCustomization: RibbonCustomization;
    showStatusBar: boolean;
    showTabTitleBar: boolean;
    emptyWorkspace?: 'home' | 'none';
  };
  editor: {
    defaultMode: 'live' | 'source' | 'reading' | 'visual';
    lineNumbers: boolean;
    spellcheck: boolean;
    autoPairBrackets: boolean;
    autoPairMarkdown: boolean;
    smartLists: boolean;
    foldHeadings: boolean;
    foldIndent: boolean;
    indentWithTabs: boolean;
    tabSize: number;
    /** How frontmatter is shown in live preview and reading view. */
    properties: 'visible' | 'collapsed' | 'hidden' | 'source';
    dateFormat: string;
    dateTimeFormat: string;
    relativeDates: boolean;
    strictLineBreaks: boolean;
    showIndentGuides: boolean;
    /** Show the note's backlinks under it in live preview and reading view. */
    backlinksInDocument: boolean;
    /** Clicking a note embed in live preview edits it where it appears. */
    editEmbedsInPlace: boolean;
    renderTables?: boolean;
    alignTableSource?: boolean;
    detectCodeLanguage?: boolean;
  };
  files: {
    displayTitleSource?: 'filename' | 'property' | 'heading' | 'property-heading';
    displayTitleProperty?: string;
    showTitlesForLinks?: boolean;
    insertTitleAsLinkText?: boolean;
    newFileLocation: 'root' | 'current' | 'folder';
    newFileFolder: string;
    newLinkFormat: 'shortest' | 'relative' | 'absolute';
    useWikilinks: boolean;
    attachmentLocation: 'root' | 'folder' | 'current' | 'subfolder' | 'note';
    attachmentFolder: string;
    attachmentNamePattern?: string;
    renameDroppedAttachments?: boolean;
    attachmentsFollowNote?: boolean;
    attachmentIgnore?: string[];
    alwaysUpdateLinks: boolean;
    trash: TrashMode;
    confirmDelete: boolean;
    /** Path prefixes hidden from search, graph and switcher. */
    excluded: string[];
    showAllExtensions: boolean;
    /** Pin the open folders' rows to the top of the file explorer while scrolling inside them. */
    stickyFolders: boolean;
    /** Missing values enable folder notes with the folder's name and hide the note row. */
    folderNotes?: boolean;
    folderNoteName?: 'folder' | 'index';
    hideFolderNote?: boolean;
    /**
     * Where a plain click on a link in a note opens, and where one in the explorer opens. Missing means
     * "current"; the defaults are left out of DEFAULT_SETTINGS to keep the entry chunk small.
     */
    openLinksIn?: OpenIn;
    openExplorerIn?: OpenIn;
    /** Opening a note that is already open in a tab focuses that tab instead of opening a duplicate. */
    reuseOpenTab: boolean;
    /**
     * Where new items appear in the explorer's manual order. Missing means "bottom"; the default is
     * left out of DEFAULT_SETTINGS to keep the entry chunk small.
     */
    manualOrderNewItems?: 'top' | 'bottom';
  };
  dailyNotes: { format: string; folder: string; template: string; openOnStartup: boolean };
  /**
   * Periodic notes by period. The daily entry holds only `enabled`; its folder, format and template
   * stay in `dailyNotes`. Missing values take the defaults in `features/workflow/periodic/config.ts`,
   * left out of DEFAULT_SETTINGS to keep the entry chunk small.
   */
  periodicNotes?: Partial<Record<'daily' | 'weekly' | 'monthly' | 'quarterly' | 'yearly', { enabled?: boolean; folder?: string; format?: string; template?: string }>>;
  templates: { folder: string; dateFormat: string; timeFormat: string; rules?: DefaultTemplateRule[]; defaultTemplate?: string };
  uniqueNote: { folder: string; template: string; format: string };
  /** Feature id -> enabled. Missing means the feature default. */
  features: Record<string, boolean>;
  /**
   * Legacy command id -> hotkey strings ("Mod+Shift+P"). Keybindings live in `.tessera/keybindings.json`;
   * entries found here are migrated into that file at startup and cleared.
   */
  hotkeys: Record<string, string[]>;
  /** Keymap preset applied between the defaults and the user's keybindings. */
  keymapPreset: 'tessera' | 'obsidian';
  /** Free-form per-feature data ("graph", "bookmarks", plugin ids). */
  data: Record<string, unknown>;
}

export interface DefaultTemplateRule {
  id: string;
  folder: string;
  template: string;
  enabled: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  appearance: {
    theme: 'system', accent: '', fontSize: 16, interfaceFont: '', textFont: '', monoFont: '', monoLigatures: true,
    themeName: MOSAIC_THEME, snippets: [], readableLineLength: true, showInlineTitle: true, showRibbon: true,
    showStatusBar: true, showTabTitleBar: true,
    ribbonCustomization: { order: [], hidden: [], showSidebarToggle: false },
  },
  editor: {
    defaultMode: 'live', lineNumbers: false, spellcheck: true, autoPairBrackets: true, autoPairMarkdown: true,
    smartLists: true, foldHeadings: true, foldIndent: true, indentWithTabs: true, tabSize: 4,
    properties: 'visible', strictLineBreaks: false, showIndentGuides: true,
    dateFormat: '', dateTimeFormat: '', relativeDates: false,
    backlinksInDocument: false, editEmbedsInPlace: true,
  },
  files: {
    newFileLocation: 'root', newFileFolder: '', newLinkFormat: 'shortest', useWikilinks: true,
    attachmentLocation: 'root', attachmentFolder: '', alwaysUpdateLinks: true, trash: 'system',
    confirmDelete: true, excluded: [], showAllExtensions: false, stickyFolders: true,
    reuseOpenTab: true,
  },
  dailyNotes: { format: 'YYYY-MM-DD', folder: '', template: '', openOnStartup: false },
  templates: { folder: '', dateFormat: 'YYYY-MM-DD', timeFormat: 'HH:mm' },
  uniqueNote: { folder: '', template: '', format: 'YYYYMMDDHHmm' },
  features: {},
  hotkeys: {},
  keymapPreset: 'tessera',
  data: {},
};

/** False when storage is blocked, where even reading it throws. */
const localStorageHas = (key: string): boolean => {
  try {
    return localStorage.getItem(key) !== null;
  } catch {
    return false;
  }
};

/** Folder inside the vault that holds this app's configuration. */
export const CONFIG_DIR = '.tessera';

/** The file explorer's manual order, written only once the user reorders something. */
export const EXPLORER_ORDER_FILE = `${CONFIG_DIR}/explorer-order.json`;

function mergeDefaults<T>(defaults: T, loaded: unknown): T {
  if (Array.isArray(defaults) || typeof defaults !== 'object' || defaults === null) {
    return (loaded === undefined || typeof loaded !== typeof defaults ? defaults : loaded) as T;
  }
  const src = (loaded && typeof loaded === 'object' ? loaded : {}) as Record<string, unknown>;
  const out: Record<string, unknown> = { ...src };
  for (const [k, v] of Object.entries(defaults as Record<string, unknown>)) out[k] = mergeDefaults(v, src[k]);
  return out as T;
}

/**
 * Reactive settings backed by `.tessera/settings.json`. Read `store.<group>.<key>` inside
 * Solid computations; write with `set(...)`. Writes are saved after a short debounce.
 */
export class SettingsStore {
  readonly store: Settings;
  private setStore: SetStoreFunction<Settings>;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** True once a setting changed since the last write, so opening a vault never rewrites an untouched file. */
  private dirty = false;
  private offStash: Promise<() => void> | undefined;
  private listeners = new Set<() => void>();
  private previewSignal = createSignal<string | null>(null);
  private previewModeSignal = createSignal<'light' | 'dark' | null>(null);

  /** Theme key shown by hover preview, not saved. `null` when no preview is active. */
  readonly themePreview: Accessor<string | null> = this.previewSignal[0];
  /** The scheme the previewed theme forces, or `null`. */
  readonly themePreviewMode: Accessor<'light' | 'dark' | null> = this.previewModeSignal[0];

  setThemePreview(key: string | null, mode: 'light' | 'dark' | null = null): void {
    this.previewModeSignal[1](mode);
    this.previewSignal[1](key);
  }

  constructor(private fs: VaultFS, private file = `${CONFIG_DIR}/settings.json`) {
    [this.store, this.setStore] = createStore<Settings>(structuredClone(DEFAULT_SETTINGS));
  }

  async load(): Promise<void> {
    let loaded: unknown;
    let mtime = 0;
    try {
      const st = await this.fs.stat(this.file);
      if (st) [loaded, mtime] = [JSON.parse(await this.fs.readText(this.file)), st.mtime];
    } catch (err) {
      console.warn('settings file is unreadable, using defaults', err);
    }
    // A page that unloaded before its save finished left a newer copy in localStorage.
    if (__SHELL__ !== 'electron' && typeof localStorage !== 'undefined') {
      const key = `tessera:settings-stash:${vaultCacheName(this.fs)}:${this.file}`;
      const m = import('./pagehideStash');
      if (localStorageHas(key)) {
        const fresh = (await m).takeStash<unknown>(key, mtime, (v) => typeof v === 'object');
        if (fresh) [loaded, this.dirty] = [fresh, true];
      }
      this.offStash ??= m.then((s) => s.installStash(() => key, () => this.dirty, () => unwrap(this.store)));
    }
    const merged = mergeDefaults(DEFAULT_SETTINGS, loaded);
    merged.appearance.ribbonCustomization = parseRibbonCustomization(merged.appearance.ribbonCustomization);
    this.setStore(reconcile(merged));
    if (this.dirty) this.scheduleSave();
  }

  /** Same call shapes as a Solid store setter: `set('editor', 'lineNumbers', true)`. */
  set: SetStoreFunction<Settings> = ((...args: unknown[]) => {
    (this.setStore as (...a: unknown[]) => void)(...args);
    this.scheduleSave();
    for (const fn of this.listeners) fn();
  }) as SetStoreFunction<Settings>;

  /** Non-reactive change notification, for code outside Solid computations. */
  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Read free-form feature data with a fallback. */
  data<T>(key: string, fallback: T): T {
    return (this.store.data[key] as T | undefined) ?? fallback;
  }

  setData(key: string, value: unknown): void {
    this.set('data', key, value as never);
  }

  private scheduleSave(): void {
    this.dirty = true;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), 400);
  }

  async flush(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.dirty) return;
    this.dirty = false;
    try {
      await this.fs.writeText(this.file, JSON.stringify(unwrap(this.store), null, 2));
    } catch (err) {
      console.error('could not save settings', err);
    }
  }
}
