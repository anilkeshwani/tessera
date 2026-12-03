import type { App } from '@/core/app';
import { legacyHotkeysToRules } from '@/core/keybindings/file';
import { OBSIDIAN_DIR, baseName, listEntries, readJsonOptional } from '../shared';
import { snippetController } from '../snippets/controller';
import { themeController } from '../themes/controller';
import { ImportSummary } from './ImportSummary';
import { isEmptyResult, mapObsidianConfig, mergeBookmarks, type BookmarkImport, type ImportInput, type ImportResult } from './map';
import { hasObsidianFolder, remember } from './state';

const BOOKMARKS_FILE = '.tessera/bookmarks.json';

// The bookmarks pane owns its file; load its store when the module exists, without a hard dependency.
const bookmarkModules = import.meta.glob<{ bookmarkStore?: (app: App) => { update(fn: (items: BookmarkImport[]) => BookmarkImport[]): void; flush(): Promise<void> } | undefined }>('/src/features/panes/bookmarks/store.ts');

/** Reads the config files (read-only) and maps them. */
export async function previewImport(app: App): Promise<ImportResult> {
  const f = (name: string) => readJsonOptional(app.fs, `${OBSIDIAN_DIR}/${name}`);
  const [appJson, appearance, dailyNotes, templates, hotkeys, bookmarks, themeDirs, snippetFiles] = await Promise.all([
    f('app.json'), f('appearance.json'), f('daily-notes.json'), f('templates.json'), f('hotkeys.json'), f('bookmarks.json'),
    listEntries(app.fs, `${OBSIDIAN_DIR}/themes`), listEntries(app.fs, `${OBSIDIAN_DIR}/snippets`),
  ]);
  const input: ImportInput = { app: appJson, appearance, dailyNotes, templates, hotkeys, bookmarks };
  return mapObsidianConfig(input, {
    themes: themeDirs.filter((e) => e.stat.type === 'folder').map((e) => baseName(e.path)),
    snippets: snippetFiles.filter((e) => e.stat.type === 'file' && e.path.toLowerCase().endsWith('.css')).map((e) => baseName(e.path).slice(0, -4)),
    hasCommand: (id) => !!app.commands.get(id),
  });
}

async function saveBookmarks(app: App, incoming: BookmarkImport[]): Promise<void> {
  for (const load of Object.values(bookmarkModules)) {
    const store = (await load().catch(() => null))?.bookmarkStore?.(app);
    if (store) {
      store.update((items) => mergeBookmarks(items, incoming));
      return void (await store.flush());
    }
  }
  let current: { items?: BookmarkImport[]; [k: string]: unknown } = {};
  const raw = await readJsonOptional(app.fs, BOOKMARKS_FILE);
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) current = raw as typeof current;
  const items = Array.isArray(current.items) ? current.items : [];
  await app.fs.writeText(BOOKMARKS_FILE, JSON.stringify({ ...current, items: mergeBookmarks(items, incoming) }, null, 2));
}

/** Writes an import result into Tessera settings and `.tessera/bookmarks.json`. Never writes to `.obsidian/`. */
export async function applyImport(app: App, r: ImportResult): Promise<void> {
  const s = app.settings;
  const set = s.set as (...a: unknown[]) => void;
  for (const group of ['files', 'editor', 'dailyNotes', 'templates'] as const) {
    for (const [k, v] of Object.entries(r.patch[group])) set(group, k, v);
  }
  const { snippets, ...appearance } = r.patch.appearance;
  for (const [k, v] of Object.entries(appearance)) set('appearance', k, v);
  if (snippets) set('appearance', 'snippets', [...new Set([...(s.store.appearance.snippets as string[]), ...snippets])]);
  // Each imported command's keys replace its defaults, as rules in .tessera/keybindings.json.
  const rules = legacyHotkeysToRules(r.hotkeys, app.commands.os);
  if (rules.length) await app.commands.updateUserRules((current) => [...current, ...rules]);
  if (r.bookmarks.length) await saveBookmarks(app, r.bookmarks);
  await s.flush();
  // Pick up themes and snippets that exist only on the Obsidian side of the vault.
  await Promise.all([snippetController(app)?.reload(), themeController(app)?.reload()]);
}

function showSummary(app: App, result: ImportResult, note?: string): void {
  app.ui.modal({ title: 'Obsidian import', class: 'modal-dialog cz-summary-modal', content: (close) => <ImportSummary result={result} close={close} note={note} /> });
}

export async function runImportCommand(app: App): Promise<void> {
  if (!(await hasObsidianFolder(app))) return app.ui.notice('This vault has no .obsidian folder to import from.', { kind: 'error' });
  try {
    const result = await previewImport(app);
    if (isEmptyResult(result)) return app.ui.notice('No Obsidian settings were found to import.');
    await applyImport(app, result);
    remember(app, 'imported');
    showSummary(app, result);
  } catch (err) {
    console.error('Obsidian import failed', err);
    app.ui.notice(`Import failed: ${(err as Error).message}`, { kind: 'error' });
  }
}
