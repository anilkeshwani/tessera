/**
 * Pure mapping from Obsidian-format config files onto Tessera settings. The key names come from
 * recalled convention, not public documentation, so every key is optional and every value is
 * type-checked. Nothing here touches the file system.
 */
import { hotkeyToString, type Hotkey, type Modifier } from '@/core/commands';
import type { Settings } from '@/core/settings';
import { hexToHsl } from '@/ui/appearance';

export interface ImportPatch {
  files: Partial<Settings['files']>;
  editor: Partial<Settings['editor']>;
  appearance: Partial<Settings['appearance']>;
  dailyNotes: Partial<Settings['dailyNotes']>;
  templates: Partial<Settings['templates']>;
}

export interface SkippedItem {
  item: string;
  reason: string;
}

export interface BookmarkImport {
  id: string;
  type: 'file' | 'folder' | 'search' | 'graph' | 'url' | 'group';
  title?: string;
  path?: string;
  subpath?: string;
  query?: string;
  url?: string;
  items?: BookmarkImport[];
  [extra: string]: unknown;
}

export interface ImportResult {
  patch: ImportPatch;
  /** Command id to hotkey strings ("Mod+Shift+P"). */
  hotkeys: Record<string, string[]>;
  bookmarks: BookmarkImport[];
  imported: string[];
  skipped: SkippedItem[];
}

export interface ImportInput {
  app?: unknown;
  appearance?: unknown;
  dailyNotes?: unknown;
  templates?: unknown;
  hotkeys?: unknown;
  bookmarks?: unknown;
}

export interface ImportContext {
  /** Names of folders in `.obsidian/themes` that contain a theme.css. */
  themes: string[];
  /** Names (without .css) of files in `.obsidian/snippets`. */
  snippets: string[];
  /** Whether Tessera has a command with this id right now. */
  hasCommand: (id: string) => boolean;
  /** Id generator for bookmark items. */
  newId?: () => string;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function trimSlashes(p: string): string {
  return p.replace(/^\/+|\/+$/g, '');
}

class Collector {
  patch: ImportPatch = { files: {}, editor: {}, appearance: {}, dailyNotes: {}, templates: {} };
  imported: string[] = [];
  skipped: SkippedItem[] = [];
  set<G extends keyof ImportPatch, K extends keyof ImportPatch[G]>(group: G, key: K, value: ImportPatch[G][K], label: string): void {
    this.patch[group][key] = value;
    this.imported.push(label);
  }
  skip(item: string, reason: string): void {
    this.skipped.push({ item, reason });
  }
}

/** Reads `obj[key]` when it passes `ok`. Absent keys are silent; wrong types are reported. */
function read<T>(c: Collector, obj: Record<string, unknown>, file: string, key: string, ok: (v: unknown) => v is T): T | undefined {
  if (!(key in obj) || obj[key] === undefined || obj[key] === null) return undefined;
  if (ok(obj[key])) return obj[key] as T;
  c.skip(`${file}: ${key}`, 'unexpected value type');
  return undefined;
}
const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
const isStr = (v: unknown): v is string => typeof v === 'string';
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function mapAppJson(raw: unknown, c: Collector): void {
  if (raw === undefined) return;
  if (!isObj(raw)) return void c.skip('app.json', 'not a JSON object');
  const f = 'app.json';
  const loc = read(c, raw, f, 'newFileLocation', isStr);
  if (loc !== undefined) {
    if (loc === 'root' || loc === 'current' || loc === 'folder') c.set('files', 'newFileLocation', loc, 'New file location');
    else c.skip(`${f}: newFileLocation`, `unknown value "${loc}"`);
  }
  const folder = read(c, raw, f, 'newFileFolderPath', isStr);
  if (folder !== undefined) c.set('files', 'newFileFolder', trimSlashes(folder), 'Folder for new files');

  const att = read(c, raw, f, 'attachmentFolderPath', isStr);
  if (att !== undefined) {
    if (att === '' || att === '/') c.set('files', 'attachmentLocation', 'root', 'Attachment location (vault root)');
    else if (att === './') c.set('files', 'attachmentLocation', 'current', 'Attachment location (next to the note)');
    else if (att.startsWith('./')) {
      c.set('files', 'attachmentLocation', 'subfolder', 'Attachment location (subfolder of the note)');
      c.set('files', 'attachmentFolder', trimSlashes(att.slice(2)), 'Attachment subfolder name');
    } else {
      c.set('files', 'attachmentLocation', 'folder', 'Attachment location (fixed folder)');
      c.set('files', 'attachmentFolder', trimSlashes(att), 'Attachment folder');
    }
  }

  const fmt = read(c, raw, f, 'newLinkFormat', isStr);
  if (fmt !== undefined) {
    if (fmt === 'shortest' || fmt === 'relative' || fmt === 'absolute') c.set('files', 'newLinkFormat', fmt, 'New link format');
    else c.skip(`${f}: newLinkFormat`, `unknown value "${fmt}"`);
  }
  const md = read(c, raw, f, 'useMarkdownLinks', isBool);
  if (md !== undefined) c.set('files', 'useWikilinks', !md, 'Wikilinks on or off');
  const upd = read(c, raw, f, 'alwaysUpdateLinks', isBool);
  if (upd !== undefined) c.set('files', 'alwaysUpdateLinks', upd, 'Update links on rename');
  const trash = read(c, raw, f, 'trashOption', isStr);
  if (trash !== undefined) {
    const map: Record<string, Settings['files']['trash']> = { system: 'system', local: 'vault', none: 'permanent' };
    if (map[trash]) c.set('files', 'trash', map[trash], 'Deleted files');
    else c.skip(`${f}: trashOption`, `unknown value "${trash}"`);
  }
  const unsupported = read(c, raw, f, 'showUnsupportedFiles', isBool);
  if (unsupported !== undefined) c.set('files', 'showAllExtensions', unsupported, 'Show all file types');

  const filters = read(c, raw, f, 'userIgnoreFilters', (v): v is unknown[] => Array.isArray(v));
  if (filters) {
    const plain: string[] = [];
    for (const e of filters) {
      if (!isStr(e) || !e.trim()) continue;
      // Entries wrapped in slashes are regular expressions in Obsidian; Tessera excludes by path prefix.
      if (/^\/.*\/$/.test(e) || /[\\^$*+?()[\]{}|]/.test(e)) c.skip(`${f}: excluded file "${e}"`, 'pattern filters are not supported');
      else plain.push(trimSlashes(e));
    }
    if (plain.length) c.set('files', 'excluded', plain, 'Excluded files');
  }

  const bool = <G extends 'editor' | 'appearance', K extends keyof ImportPatch[G]>(key: string, group: G, to: K, label: string) => {
    const v = read(c, raw, f, key, isBool);
    if (v !== undefined) c.set(group, to, v as ImportPatch[G][K], label);
  };
  bool('strictLineBreaks', 'editor', 'strictLineBreaks', 'Strict line breaks');
  if (read(c, raw, f, 'vimMode', isBool) === true) c.skip(`${f}: Vim key bindings`, 'Tessera has no Vim mode');
  bool('useTab', 'editor', 'indentWithTabs', 'Indent with tabs');
  bool('spellcheck', 'editor', 'spellcheck', 'Spellcheck');
  bool('showLineNumber', 'editor', 'lineNumbers', 'Line numbers');
  bool('foldHeading', 'editor', 'foldHeadings', 'Fold headings');
  bool('foldIndent', 'editor', 'foldIndent', 'Fold indent');
  bool('showIndentGuide', 'editor', 'showIndentGuides', 'Indentation guides');
  bool('readableLineLength', 'appearance', 'readableLineLength', 'Readable line length');
  bool('showInlineTitle', 'appearance', 'showInlineTitle', 'Inline title');
  const tab = read(c, raw, f, 'tabSize', isNum);
  if (tab !== undefined && tab >= 1 && tab <= 16) c.set('editor', 'tabSize', Math.round(tab), 'Tab size');

  const view = read(c, raw, f, 'defaultViewMode', isStr);
  const live = read(c, raw, f, 'livePreview', isBool);
  if (view === 'preview') c.set('editor', 'defaultMode', 'reading', 'Default editing mode (reading)');
  else if (live === false) c.set('editor', 'defaultMode', 'source', 'Default editing mode (source)');
  else if (live === true) c.set('editor', 'defaultMode', 'live', 'Default editing mode (live preview)');
  const props = read(c, raw, f, 'propertiesInDocument', isStr);
  if (props !== undefined) {
    if (props === 'visible' || props === 'hidden' || props === 'source') c.set('editor', 'properties', props, 'Properties in document');
    else c.skip(`${f}: propertiesInDocument`, `unknown value "${props}"`);
  }
}

export function mapAppearanceJson(raw: unknown, ctx: ImportContext, c: Collector): void {
  if (raw === undefined) return;
  if (!isObj(raw)) return void c.skip('appearance.json', 'not a JSON object');
  const f = 'appearance.json';
  const scheme = read(c, raw, f, 'theme', isStr) ?? read(c, raw, f, 'baseTheme', isStr);
  if (scheme !== undefined) {
    const map: Record<string, Settings['appearance']['theme']> = { obsidian: 'dark', dark: 'dark', moonstone: 'light', light: 'light', system: 'system' };
    if (map[scheme]) c.set('appearance', 'theme', map[scheme], 'Color scheme');
    else c.skip(`${f}: theme`, `unknown value "${scheme}"`);
  }
  const accent = read(c, raw, f, 'accentColor', isStr);
  if (accent) {
    if (hexToHsl(accent)) c.set('appearance', 'accent', accent, 'Accent color');
    else c.skip(`${f}: accentColor`, `"${accent}" is not a hex color`);
  }
  const size = read(c, raw, f, 'baseFontSize', isNum);
  if (size !== undefined) c.set('appearance', 'fontSize', Math.max(12, Math.min(24, Math.round(size))), 'Base font size');
  const fonts: [string, 'interfaceFont' | 'textFont' | 'monoFont', string][] = [
    ['interfaceFontFamily', 'interfaceFont', 'Interface font'], ['textFontFamily', 'textFont', 'Text font'], ['monospaceFontFamily', 'monoFont', 'Monospace font'],
  ];
  for (const [key, to, label] of fonts) {
    const v = read(c, raw, f, key, isStr);
    if (v?.trim()) c.set('appearance', to, v.trim(), label);
  }
  const theme = read(c, raw, f, 'cssTheme', isStr);
  if (theme === '') {
    c.set('appearance', 'themeName', '', 'Vanilla theme');
  } else if (theme) {
    if (ctx.themes.includes(theme)) c.set('appearance', 'themeName', `obsidian:${theme}`, `Theme "${theme}" (read from .obsidian/themes)`);
    else c.skip(`${f}: theme "${theme}"`, 'not found in .obsidian/themes');
  }
  const snippets = read(c, raw, f, 'enabledCssSnippets', (v): v is unknown[] => Array.isArray(v));
  if (snippets) {
    const keys: string[] = [];
    for (const s of snippets) {
      if (!isStr(s)) continue;
      if (ctx.snippets.includes(s)) keys.push(`obsidian:${s}`);
      else c.skip(`${f}: snippet "${s}"`, 'file not found in .obsidian/snippets');
    }
    if (keys.length) c.set('appearance', 'snippets', keys, `${keys.length} enabled CSS snippet${keys.length === 1 ? '' : 's'}`);
  }
}

export function mapDailyNotesJson(raw: unknown, c: Collector): void {
  if (raw === undefined) return;
  if (!isObj(raw)) return void c.skip('daily-notes.json', 'not a JSON object');
  const f = 'daily-notes.json';
  const format = read(c, raw, f, 'format', isStr);
  if (format?.trim()) c.set('dailyNotes', 'format', format.trim(), 'Daily note format');
  const folder = read(c, raw, f, 'folder', isStr);
  if (folder !== undefined) c.set('dailyNotes', 'folder', trimSlashes(folder), 'Daily note folder');
  const template = read(c, raw, f, 'template', isStr);
  if (template !== undefined) c.set('dailyNotes', 'template', template.trim(), 'Daily note template');
  const auto = read(c, raw, f, 'autorun', isBool);
  if (auto !== undefined) c.set('dailyNotes', 'openOnStartup', auto, 'Open daily note on startup');
}

export function mapTemplatesJson(raw: unknown, c: Collector): void {
  if (raw === undefined) return;
  if (!isObj(raw)) return void c.skip('templates.json', 'not a JSON object');
  const f = 'templates.json';
  const folder = read(c, raw, f, 'folder', isStr);
  if (folder !== undefined) c.set('templates', 'folder', trimSlashes(folder), 'Template folder');
  const date = read(c, raw, f, 'dateFormat', isStr);
  if (date?.trim()) c.set('templates', 'dateFormat', date.trim(), 'Template date format');
  const time = read(c, raw, f, 'timeFormat', isStr);
  if (time?.trim()) c.set('templates', 'timeFormat', time.trim(), 'Template time format');
}

/**
 * Obsidian command id to Tessera command id, for the commands that do the same thing. The
 * Obsidian ids are recalled convention (unconfirmed); an entry applies only when the Tessera id exists.
 */
export const HOTKEY_COMMAND_MAP: Record<string, string> = {
  'command-palette:open': 'command-palette:open',
  'switcher:open': 'switcher:open',
  'global-search:open': 'global-search:open',
  'app:go-back': 'app:go-back',
  'app:go-forward': 'app:go-forward',
  'app:open-settings': 'app:open-settings',
  'app:toggle-left-sidebar': 'app:toggle-left-sidebar',
  'app:toggle-right-sidebar': 'app:toggle-right-sidebar',
  'file-explorer:new-file': 'app:new-note',
  'file-explorer:open': 'file-explorer:open',
  'file-explorer:reveal-active-file': 'file-explorer:reveal-active-file',
  'workspace:new-tab': 'workspace:new-tab',
  'workspace:close': 'workspace:close',
  'workspace:next-tab': 'workspace:next-tab',
  'workspace:previous-tab': 'workspace:previous-tab',
  'workspace:goto-last-tab': 'workspace:goto-last-tab',
  'workspace:toggle-pin': 'workspace:toggle-pin',
  'workspace:split-vertical': 'workspace:split-right',
  'workspace:split-horizontal': 'workspace:split-down',
  'workspace:undo-close-pane': 'workspace:undo-close-pane',
  'graph:open': 'graph:open',
  'graph:open-local': 'graph:open-local',
  'backlink:open': 'backlinks:open',
  'outline:open': 'outline:open',
  'tag-pane:open': 'tags-view:open',
  'bookmarks:open': 'bookmarks:open',
  'bookmarks:bookmark-current-view': 'bookmarks:bookmark-current-file',
  'daily-notes': 'daily-notes:open',
  'markdown:toggle-preview': 'editor:toggle-reading',
  'editor:toggle-bold': 'editor:toggle-bold',
  'editor:toggle-italics': 'editor:toggle-italic',
  'editor:toggle-strikethrough': 'editor:toggle-strikethrough',
  'editor:toggle-highlight': 'editor:toggle-highlight',
  'editor:toggle-code': 'editor:toggle-code',
  'editor:toggle-bullet-list': 'editor:toggle-bullet-list',
  'editor:toggle-numbered-list': 'editor:toggle-numbered-list',
  'editor:toggle-checklist-status': 'editor:toggle-checklist-status',
  'editor:insert-link': 'editor:insert-link',
  'editor:insert-wikilink': 'editor:insert-wikilink',
  'editor:insert-callout': 'editor:insert-callout',
  'editor:insert-table': 'editor:insert-table',
  'editor:insert-horizontal-rule': 'editor:insert-hr',
  'editor:insert-footnote': 'editor:insert-footnote',
  'editor:indent-list': 'editor:indent',
  'editor:unindent-list': 'editor:outdent',
  'editor:swap-line-up': 'editor:move-line-up',
  'editor:swap-line-down': 'editor:move-line-down',
  'editor:fold-all': 'editor:fold-all',
  'editor:unfold-all': 'editor:unfold-all',
  'editor:toggle-fold': 'editor:toggle-fold',
  'editor:follow-link': 'editor:follow-link',
  'editor:open-search': 'editor:find',
  'editor:open-search-replace': 'editor:replace',
};

const MODIFIERS: Record<string, Modifier> = {
  mod: 'Mod', ctrl: 'Ctrl', control: 'Ctrl', meta: 'Meta', cmd: 'Meta', command: 'Meta', alt: 'Alt', option: 'Alt', shift: 'Shift',
};

/** `{modifiers: ["Mod", "Shift"], key: "P"}` to a Hotkey. Null when the shape is wrong. */
export function parseObsidianHotkey(raw: unknown): Hotkey | null {
  if (!isObj(raw) || !isStr(raw.key) || !raw.key) return null;
  const mods = Array.isArray(raw.modifiers) ? raw.modifiers : [];
  const out: Modifier[] = [];
  for (const m of mods) {
    const mapped = isStr(m) ? MODIFIERS[m.toLowerCase()] : undefined;
    if (!mapped) return null;
    if (!out.includes(mapped)) out.push(mapped);
  }
  return { modifiers: out, key: raw.key };
}

export function mapHotkeysJson(raw: unknown, ctx: ImportContext, c: Collector, out: Record<string, string[]>): void {
  if (raw === undefined) return;
  if (!isObj(raw)) return void c.skip('hotkeys.json', 'not a JSON object');
  let count = 0;
  for (const [obsId, list] of Object.entries(raw)) {
    if (!Array.isArray(list) || !list.length) continue;
    const target = HOTKEY_COMMAND_MAP[obsId];
    if (!target) {
      c.skip(`hotkey for ${obsId}`, 'no equivalent Tessera command');
      continue;
    }
    if (!ctx.hasCommand(target)) {
      c.skip(`hotkey for ${obsId}`, `Tessera command ${target} is not available`);
      continue;
    }
    const keys = list.map(parseObsidianHotkey).filter((h): h is Hotkey => h !== null).map(hotkeyToString);
    if (!keys.length) {
      c.skip(`hotkey for ${obsId}`, 'unrecognized key format');
      continue;
    }
    out[target] = keys;
    count++;
  }
  if (count) c.imported.push(`${count} hotkey${count === 1 ? '' : 's'}`);
}

const BOOKMARK_TYPES = new Set(['file', 'folder', 'search', 'graph', 'url', 'group']);

function mapBookmarkItems(raw: unknown, newId: () => string, c: Collector, depth = 0): BookmarkImport[] {
  if (!Array.isArray(raw) || depth > 12) return [];
  const out: BookmarkImport[] = [];
  for (const r of raw) {
    if (!isObj(r) || !isStr(r.type) || !BOOKMARK_TYPES.has(r.type)) {
      c.skip(`bookmark${isObj(r) && isStr(r.type) ? ` of type "${r.type}"` : ''}`, 'unsupported kind');
      continue;
    }
    const item: BookmarkImport = { id: newId(), type: r.type as BookmarkImport['type'] };
    for (const k of ['title', 'path', 'subpath', 'query', 'url'] as const) if (isStr(r[k])) item[k] = r[k] as string;
    if (isNum(r.ctime)) item.ctime = r.ctime;
    if (item.type === 'group') item.items = mapBookmarkItems(r.items, newId, c, depth + 1);
    else if ((item.type === 'file' || item.type === 'folder') && !item.path) {
      c.skip('bookmark without a path', 'missing path');
      continue;
    } else if (item.type === 'url' && !item.url) continue;
    out.push(item);
  }
  return out;
}

export function countBookmarks(items: BookmarkImport[]): number {
  return items.reduce((n, i) => n + (i.type === 'group' ? countBookmarks(i.items ?? []) : 1), 0);
}

let idCounter = 0;
const defaultId = () => `ob${Date.now().toString(36)}${(idCounter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export function mapBookmarksJson(raw: unknown, c: Collector, newId: () => string): BookmarkImport[] {
  if (raw === undefined) return [];
  if (!isObj(raw)) {
    c.skip('bookmarks.json', 'not a JSON object');
    return [];
  }
  const items = mapBookmarkItems(raw.items, newId, c);
  const n = countBookmarks(items);
  if (n) c.imported.push(`${n} bookmark${n === 1 ? '' : 's'}`);
  return items;
}

/** Maps every config file that was present. Missing files are `undefined` and produce no entries. */
export function mapObsidianConfig(input: ImportInput, ctx: ImportContext): ImportResult {
  const c = new Collector();
  const hotkeys: Record<string, string[]> = {};
  mapAppJson(input.app, c);
  mapAppearanceJson(input.appearance, ctx, c);
  mapDailyNotesJson(input.dailyNotes, c);
  mapTemplatesJson(input.templates, c);
  mapHotkeysJson(input.hotkeys, ctx, c, hotkeys);
  const bookmarks = mapBookmarksJson(input.bookmarks, c, ctx.newId ?? defaultId);
  return { patch: c.patch, hotkeys, bookmarks, imported: c.imported, skipped: c.skipped };
}

export function isEmptyResult(r: ImportResult): boolean {
  return !r.imported.length && !r.skipped.length;
}

const signature = (i: { type: string; path?: string; subpath?: string; query?: string; url?: string; title?: string }): string =>
  [i.type, i.path ?? '', i.subpath ?? '', i.query ?? '', i.url ?? '', i.type === 'group' ? i.title ?? '' : ''].join('\u0000');

/** Appends incoming bookmarks that the list does not hold yet. Groups with the same title merge. Does not mutate. */
export function mergeBookmarks<T extends { type: string; id: string; path?: string; subpath?: string; query?: string; url?: string; title?: string; items?: T[] }>(existing: T[], incoming: T[]): T[] {
  const out = [...existing];
  for (const inc of incoming) {
    const at = out.findIndex((e) => signature(e) === signature(inc));
    if (at < 0) out.push(inc);
    else if (inc.type === 'group') out[at] = { ...out[at], items: mergeBookmarks(out[at].items ?? [], inc.items ?? []) };
  }
  return out;
}
