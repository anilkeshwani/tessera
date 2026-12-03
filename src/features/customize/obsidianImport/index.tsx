import type { App, Feature } from '@/core/app';
import { lazyTab } from '../lazyTab';
import { OBSIDIAN_DIR, baseName, listEntries, readJsonOptional } from '../shared';
import { snippetController } from '../snippets/controller';
import { themeController } from '../themes/controller';
import { ImportSummary } from './ImportSummary';
import { isEmptyResult, mapObsidianConfig, mergeBookmarks, type BookmarkImport, type ImportInput, type ImportResult } from './map';

const STATE_KEY = 'obsidianImport';
const BOOKMARKS_FILE = '.tessera/bookmarks.json';

interface ImportState {
  answered?: 'imported' | 'declined';
  at?: string;
}

// The bookmarks pane owns its file; load its store when the module exists, without a hard dependency.
const bookmarkModules = import.meta.glob<{ bookmarkStore?: (app: App) => { update(fn: (items: BookmarkImport[]) => BookmarkImport[]): void; flush(): Promise<void> } | undefined }>('/src/features/panes/bookmarks/store.ts');

export async function hasObsidianFolder(app: App): Promise<boolean> {
  try {
    return !!(await app.fs.stat(OBSIDIAN_DIR));
  } catch {
    return false;
  }
}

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
  for (const [id, keys] of Object.entries(r.hotkeys)) set('hotkeys', id, keys);
  if (r.bookmarks.length) await saveBookmarks(app, r.bookmarks);
  await s.flush();
  // Pick up themes and snippets that exist only on the Obsidian side of the vault.
  await Promise.all([snippetController(app)?.reload(), themeController(app)?.reload()]);
}

function remember(app: App, answered: ImportState['answered']): void {
  app.settings.setData(STATE_KEY, { answered, at: new Date().toISOString() } satisfies ImportState);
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

/** Asks once, shortly after the vault opens, when `.obsidian/` exists and the question was never answered. */
async function promptOnce(app: App, cancelled: () => boolean): Promise<void> {
  if (app.settings.data<ImportState>(STATE_KEY, {}).answered) return;
  if (!(await hasObsidianFolder(app)) || cancelled()) return;
  const ui = app.ui as App['ui'] & { hasModal?: () => boolean };
  // Wait for any open dialog instead of stacking on it.
  for (let i = 0; i < 20 && ui.hasModal?.(); i++) await new Promise((r) => setTimeout(r, 500));
  if (cancelled()) return;
  const yes = await ui.confirm({
    title: 'Import Obsidian settings?',
    message: 'This vault has an .obsidian folder. Tessera can copy matching settings (theme, snippets, daily notes, templates, link and attachment options, hotkeys and bookmarks). It does not change the .obsidian folder. You can also do this later from Settings, Import from Obsidian.',
    confirmLabel: 'Import',
  });
  if (cancelled()) return;
  if (!yes) return remember(app, 'declined');
  await runImportCommand(app);
}

export const obsidianImportFeature: Feature = {
  id: 'obsidian-import',
  name: 'Obsidian settings import',
  description: 'Imports documented settings from the .obsidian folder, once.',
  core: true,
  setup(app) {
    let off = false;
    const offs = [
      app.workspace.registerSettingsTab({ id: 'obsidian-import', title: 'Import from Obsidian', icon: 'import', order: 34, section: 'options', component: lazyTab(app, () => import('./ImportTab')) }),
      app.commands.register({ id: 'obsidian-import:run', name: 'Import settings from Obsidian', icon: 'import', run: () => runImportCommand(app) }),
    ];
    const timer = setTimeout(() => void promptOnce(app, () => off).catch((err) => console.warn('Obsidian import prompt failed', err)), 2500);
    return () => {
      off = true;
      clearTimeout(timer);
      offs.forEach((o) => o());
    };
  },
};

