/**
 * Public API for Tessera plugins (version 1). This is Tessera's own API. It is not compatible with
 * the Obsidian plugin API: plugins written for Obsidian do not run here and the reverse.
 *
 * A plugin is a folder `.tessera/plugins/<id>/` with `manifest.json` and `main.js`. `main.js`
 * default-exports `{ onload(api), onunload?() }` or a class with the same methods. Everything a
 * plugin registers through `api` is removed when the plugin is disabled, even if `onunload` throws.
 *
 * The API is a facade over `App`. Plugins that need more can reach `api.app`, which is the full
 * (unversioned) App and may change without notice.
 */
import type { App } from './app';
import type { Hotkey } from './commands';
import type { FileCache } from './metadata/types';
import type { EditorHandle } from '@/editor/api';

/** Bumped on breaking changes to this file. Plugins can read it as `api.apiVersion`. */
export const PLUGIN_API_VERSION = 1;

export interface PluginManifest {
  /** Folder-safe identifier: lowercase letters, digits, "-" and "_". Must equal the folder name. */
  id: string;
  name: string;
  /** Semver of the plugin. */
  version: string;
  /** Lowest Tessera version the plugin supports, e.g. "0.1.0". */
  minAppVersion: string;
  description: string;
  author: string;
  /** Hide on the phone layout. Informational; Tessera still loads the plugin. */
  isDesktopOnly?: boolean;
}

export interface PluginCommand {
  /** Local id. Registered as `<plugin id>:<id>`. */
  id: string;
  name: string;
  /** Lucide icon name. */
  icon?: string;
  hotkeys?: Hotkey[];
  run?: () => void | Promise<void>;
  /** Conditional command: `checking` is true when asking whether the command is available now. */
  check?: (checking: boolean) => boolean | void;
}

export interface PluginSettingBase {
  /** Key under which the value is stored and read with `api.settings.get(key)`. */
  key: string;
  name: string;
  description?: string;
}
export type PluginSettingField =
  | (PluginSettingBase & { type: 'toggle'; default: boolean })
  | (PluginSettingBase & { type: 'text'; default: string; placeholder?: string })
  | (PluginSettingBase & { type: 'number'; default: number; min?: number; max?: number; step?: number })
  | (PluginSettingBase & { type: 'select'; default: string; options: { value: string; label: string }[] });

export type PluginSettingValue = boolean | string | number;

export interface PluginSettings {
  /** Stored value, else the schema default, else undefined. */
  get<T extends PluginSettingValue = PluginSettingValue>(key: string): T | undefined;
  /** Stores a value in `.tessera/plugins/<id>/settings.json` and updates the settings tab. */
  set(key: string, value: PluginSettingValue): void;
  /** Subscribes to changes made by the user in the settings tab or by `set`. */
  onChange(fn: (key: string, value: PluginSettingValue) => void): void;
}

export interface PluginStatusBarItem {
  /** The element in the status bar. Fill it with text or DOM. */
  readonly el: HTMLElement;
  setText(text: string): void;
  setTitle(title: string): void;
  remove(): void;
}

export interface PluginViewContext {
  /** Vault path when the tab shows a file. */
  file?: string;
  /** Persisted view state. */
  state: Record<string, unknown>;
  /** Runs when the tab closes or the plugin unloads. */
  addCleanup(fn: () => void): void;
}

export interface PluginViewDefinition {
  /** Local view type. Registered as `plugin:<plugin id>:<type>`. */
  type: string;
  title: string;
  /** Lucide icon name. */
  icon: string;
  /** Lowercase file extensions this view opens by default, e.g. ["board"]. */
  extensions?: string[];
  /** Fills `el`. May return a cleanup function. */
  mount(el: HTMLElement, ctx: PluginViewContext): void | (() => void);
}

export interface PluginPaneDefinition {
  /** Local id. Registered as `plugin:<plugin id>:<id>`. */
  id: string;
  title: string;
  icon: string;
  side: 'left' | 'right';
  order?: number;
  mount(el: HTMLElement): void | (() => void);
}

export interface PluginRibbonAction {
  id: string;
  title: string;
  icon: string;
  order?: number;
  onClick: (ev: MouseEvent) => void;
}

export interface PluginRenderContext {
  /** Path of the note being rendered. */
  sourcePath: string;
  addCleanup(fn: () => void): void;
  /** Source text and line range of the section that produced `el`, when known. */
  getSectionInfo(el: HTMLElement): { text: string; lineStart: number; lineEnd: number } | null;
}
/** Renders a fenced block of one language into `el`, an empty div that replaces the code block. */
export type PluginCodeBlockProcessor = (source: string, el: HTMLElement, ctx: PluginRenderContext) => void | Promise<void>;
/** Runs on every rendered section after built-in rendering. */
export type PluginPostProcessor = (el: HTMLElement, ctx: PluginRenderContext) => void | Promise<void>;

export interface PluginVault {
  read(path: string): Promise<string>;
  /** Creates or overwrites a file. Creates missing folders. */
  write(path: string, text: string): Promise<void>;
  /** Creates a file. Rejects when it exists. */
  create(path: string, text?: string): Promise<void>;
  exists(path: string): boolean;
  /** Moves to the trash configured in settings, asking for confirmation when that setting is on. */
  delete(path: string): Promise<boolean>;
  /** Renames or moves and rewrites links. */
  rename(path: string, newPath: string): Promise<void>;
  /** Paths of all notes (".md"). */
  markdownFiles(): string[];
  /** Paths of all files. */
  files(): string[];
  /** Creates a note in the folder the user's settings choose for new notes. Returns its path. */
  createNote(opts?: { name?: string; folder?: string; content?: string }): Promise<string>;
}

export interface PluginMetadata {
  /** Everything the index knows about a note (headings, links, tags, tasks, frontmatter). */
  getCache(path: string): FileCache | undefined;
  /** Frontmatter and inline tags with a leading "#". */
  tags(path: string): string[];
  /** Resolves link text such as "Note" to a vault path, or null. */
  resolve(linkText: string, sourcePath: string): string | null;
  /** Paths of notes that link to `path`. */
  backlinks(path: string): string[];
  /** Every tag in the vault with its note count. */
  tagCounts(): Map<string, number>;
  /** Resolves when the first index pass has finished. */
  readonly ready: Promise<void>;
}

export interface PluginWorkspace {
  /** Path shown by the focused tab, or null. */
  activeFile(): string | null;
  /** Editor of the focused tab when it is a Markdown view in an editing mode. */
  activeEditor(): EditorHandle | null;
  openFile(path: string, opts?: { target?: 'current' | 'tab' | 'split-right' | 'split-down' }): Promise<void>;
  /** Opens a registered view by its full type (`plugin:<id>:<type>`) in a tab. */
  openView(type: string): void;
  registerView(def: PluginViewDefinition): void;
  registerPane(def: PluginPaneDefinition): void;
  addRibbonAction(action: PluginRibbonAction): void;
  addStatusBarItem(opts?: { order?: number }): PluginStatusBarItem;
  /** Shows a registered sidebar pane by its local id. */
  revealPane(id: string): void;
}

export interface PluginEvents {
  'vault:create': [path: string];
  'vault:modify': [path: string];
  'vault:delete': [path: string];
  'vault:rename': [path: string, oldPath: string];
  /** One note was (re)indexed. */
  'metadata:changed': [path: string];
  /** The link graph is up to date again. */
  'metadata:resolved': [];
  'workspace:active-file': [path: string | null];
}

export interface PluginApi {
  readonly apiVersion: number;
  /** Tessera version, e.g. "0.1.0". */
  readonly appVersion: string;
  readonly manifest: PluginManifest;
  /** The plugin's folder, vault-relative: `.tessera/plugins/<id>`. */
  readonly dir: string;
  /** True on the phone layout. */
  readonly isMobile: boolean;
  /** Escape hatch to the whole App. Unversioned and unstable. */
  readonly app: App;

  addCommand(cmd: PluginCommand): void;
  /** Reads `.tessera/plugins/<id>/data.json`. Null when the file does not exist. */
  loadData<T = unknown>(): Promise<T | null>;
  saveData(data: unknown): Promise<void>;
  /** Values for the declarative settings tab. */
  readonly settings: PluginSettings;
  /** Adds a settings tab built from a schema. Call once, usually in `onload`. */
  addSettingTab(fields: PluginSettingField[], opts?: { title?: string }): void;

  readonly vault: PluginVault;
  readonly metadata: PluginMetadata;
  readonly workspace: PluginWorkspace;

  registerCodeBlockProcessor(lang: string, fn: PluginCodeBlockProcessor): void;
  registerPostProcessor(fn: PluginPostProcessor): void;

  /** Subscribes to an event. Removed automatically on unload. Returns an early unsubscribe. */
  on<K extends keyof PluginEvents>(name: K, fn: (...args: PluginEvents[K]) => void): () => void;
  /** `setInterval` that stops on unload. */
  registerInterval(fn: () => void, ms: number): void;
  /** `addEventListener` that is removed on unload. */
  registerDomEvent<K extends keyof DocumentEventMap>(target: Document | HTMLElement | Window, type: K | string, fn: (ev: Event) => void, opts?: AddEventListenerOptions | boolean): void;
  /** Runs `fn` on unload, after `onunload`, in reverse registration order. */
  addCleanup(fn: () => void): void;

  notice(message: string, opts?: { timeout?: number; kind?: 'info' | 'error' }): void;
}

/** What `main.js` default-exports (or the instance of the exported class). */
export interface PluginInstance {
  onload(api: PluginApi): void | Promise<void>;
  onunload?(): void | Promise<void>;
}
