import type { App } from '@/core/app';
import { basename, dirname, extname, normalizePath } from '@/core/path';
import { fsErrorCode } from '@/core/remote/fsErrorCode';
import { remoteExpect } from '@/core/remote/writeExpect';
import type { LibraryEntry } from './protocol';
import type { DiagramSession } from './session';

export const SCRATCHPAD_PATH = '.tessera/diagrams/scratchpad.drawiolib';
export const OPEN_LIBRARIES_KEY = 'diagrams:libraries';
export const MAX_LIBRARY_BYTES = 20 * 1024 * 1024;
export const MAX_LIBRARY_ENTRIES = 1000;

type StockEntry = { xml: string; w: number; h: number; title: string };

export function escapeLibraryXml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

/** The library's entries; `all` keeps entries past the 1,000 the panel shows, for rewriting the file whole. */
export function parseLibraryFile(text: string, all = false): unknown[] {
  checkLibrarySize(text);
  const match = /^<mxlibrary>([\s\S]*)<\/mxlibrary>$/.exec(text.trim());
  if (!match || /[<>]/.test(match[1].replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, ''))) {
    throw new Error('Expected an <mxlibrary> file.');
  }
  const json = match[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>|&(?:#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (token, cdata: string | undefined) => {
    if (cdata !== undefined) return cdata;
    switch (token) {
      case '&amp;': return '&';
      case '&lt;': return '<';
      case '&gt;': return '>';
      case '&quot;': return '"';
      case '&apos;': return "'";
      default: return String.fromCodePoint(Number(token.startsWith('&#x') ? '0x' + token.slice(3, -1) : token.slice(2, -1)));
    }
  });
  const parsed: unknown = JSON.parse(json);
  if (!Array.isArray(parsed)) throw new Error('Expected a list of shapes.');
  return all ? parsed : parsed.slice(0, MAX_LIBRARY_ENTRIES);
}

function checkLibrarySize(text: string): void {
  if (typeof text !== 'string' || text.length > MAX_LIBRARY_BYTES || new TextEncoder().encode(text).length > MAX_LIBRARY_BYTES) {
    throw new Error('Shape libraries must be text files of 20 MB or less.');
  }
}

function wrapLibrary(entries: unknown[]): string {
  if (entries.length > MAX_LIBRARY_ENTRIES) throw new Error('A shape library can hold up to 1,000 entries.');
  const text = '<mxlibrary>' + escapeLibraryXml(JSON.stringify(entries, null, 2)) + '</mxlibrary>\n';
  checkLibrarySize(text);
  return text;
}

function stockEntry(entry: LibraryEntry): StockEntry {
  return { xml: entry.xml, w: entry.width, h: entry.height, title: entry.title };
}

export function serializeLibraryFile(entries: LibraryEntry[]): string {
  if (entries.length > MAX_LIBRARY_ENTRIES) throw new Error('A shape library can hold up to 1,000 entries.');
  return wrapLibrary(entries.map(stockEntry));
}

function validPath(path: string): boolean {
  return !path.split('/').some((part) => !part || part === '.' || part === '..' || /[\\:\u0000-\u001f]/.test(part));
}

export function isLibraryPath(path: string): boolean {
  return typeof path === 'string' && validPath(path) && ['drawiolib', 'xml'].includes(extname(path));
}

export function libraryPath(folder: string, name: string): string {
  const file = name.trim();
  if (!file || file === '.' || file === '..' || basename(file) !== file || /[\\:*?"<>|\u0000-\u001f]/.test(file) ||
      (folder !== '' && !validPath(folder))) {
    throw new Error('Enter a library name without a folder or special characters.');
  }
  const path = (folder ? folder + '/' : '') + (isLibraryPath(file) ? file : file + '.drawiolib');
  return normalizePath(path);
}

function checkPath(path: string): void {
  if (!isLibraryPath(path)) throw new Error('Choose a .drawiolib or .xml file inside the vault.');
}

/** `.xml` files larger than this are not read to find out whether they are libraries. */
const SNIFF_MAX_BYTES = 2 * 1024 * 1024;
const sniffed = new Map<string, { mtime: number; library: boolean }>();

export async function listLibraries(app: App): Promise<string[]> {
  const candidates: string[] = [];
  const libraries: string[] = [];
  for (const file of app.vault.all()) {
    if (file.isFolder || file.path === SCRATCHPAD_PATH || !isLibraryPath(file.path)) continue;
    // A .drawiolib file is a library by name; an .xml file is read only when small, once per version.
    if (file.path.toLowerCase().endsWith('.drawiolib')) {
      if (file.stat.size <= MAX_LIBRARY_BYTES) libraries.push(file.path);
      continue;
    }
    if (file.stat.size > SNIFF_MAX_BYTES) continue;
    const known = sniffed.get(file.path);
    if (known && known.mtime === file.stat.mtime) {
      if (known.library) libraries.push(file.path);
      continue;
    }
    // At most 250 unread files per scan; the rest are read on a later open.
    if (candidates.length < 250) candidates.push(file.path);
  }
  // VaultFS reads whole files, so limit how many candidates can be in memory at once.
  for (let i = 0; i < candidates.length; i += 4) {
    const found = await Promise.all(candidates.slice(i, i + 4).map(async (path) => {
      const text = await app.vault.read(path).catch(() => '');
      const library = text.slice(0, 256).trimStart().startsWith('<mxlibrary>');
      sniffed.set(path, { mtime: app.vault.get(path)?.stat.mtime ?? 0, library });
      return library ? path : null;
    }));
    libraries.push(...found.filter((path): path is string => path !== null));
  }
  return libraries.sort((a, b) => a.localeCompare(b));
}

export async function readLibrary(app: App, path: string): Promise<string> {
  checkPath(path);
  const stat = app.vault.get(path)?.stat ?? await app.vault.fs.stat(path);
  if (stat && stat.size > MAX_LIBRARY_BYTES) throw new Error('Shape libraries must be 20 MB or less.');
  if (!stat && path === SCRATCHPAD_PATH) return serializeLibraryFile([]);
  const text = await app.vault.read(path);
  checkLibrarySize(text);
  return text;
}

export async function writeLibrary(app: App, path: string, text: string, expected: string): Promise<void> {
  checkPath(path);
  parseLibraryFile(text);
  const { vault } = app;
  if (path === SCRATCHPAD_PATH) await vault.createFolder(dirname(path));
  await withLibraryLock(app, path, async () => {
    const existing = await readLibrary(app, path);
    if (existing !== expected) throw new Error('The library changed on disk. Close and reopen it before saving.');
    const absent = path === SCRATCHPAD_PATH && existing !== undefined && !(await vault.fs.stat(path));
    await vault.modify(path, text, await remoteExpect(vault.fs, absent ? null : existing));
  });
}

async function withLibraryLock<T>(app: App, path: string, work: () => Promise<T>): Promise<T> {
  const locks = globalThis.navigator?.locks;
  return locks ? locks.request(`${app.vault.cacheName}:${path}`, work) : work();
}

export async function addToScratchpad(session: DiagramSession): Promise<boolean> {
  const entries = await session.engine.call('entriesFromSelection', false);
  if (!entries.length) return false;
  const { app } = session;
  const { vault } = app;
  await vault.createFolder(dirname(SCRATCHPAD_PATH));
  // Entries are appended to the file's own list, so shapes the panel cannot show are kept as they are.
  const append = (text: string) => wrapLibrary([...parseLibraryFile(text, true), ...entries.map(stockEntry)]);
  await withLibraryLock(app, SCRATCHPAD_PATH, async () => {
    for (let retry = 0; ; retry++) {
      const stat = await vault.fs.stat(SCRATCHPAD_PATH);
      if (stat && stat.size > MAX_LIBRARY_BYTES) throw new Error('The scratchpad exceeds 20 MB.');
      const old = stat ? await vault.read(SCRATCHPAD_PATH) : null;
      try {
        await vault.modify(SCRATCHPAD_PATH, append(old ?? serializeLibraryFile([])), await remoteExpect(vault.fs, old));
        return;
      } catch (error) {
        if (fsErrorCode(error) !== 'ECONFLICT' || retry >= 3) throw error;
      }
    }
  });
  return true;
}

export async function createLibrary(app: App, folder: string, name: string, entries: LibraryEntry[]): Promise<string> {
  const path = libraryPath(folder, name);
  return withLibraryLock(app, path, async () => {
    if (await app.vault.fs.stat(path)) throw new Error('A file with that name already exists.');
    await app.vault.create(path, serializeLibraryFile(entries));
    return path;
  });
}

export function openLibraryPaths(app: App): string[] {
  const paths = app.settings.data<unknown>(OPEN_LIBRARIES_KEY, []);
  return Array.isArray(paths)
    ? [...new Set(paths.filter((path) => isLibraryPath(path) && path !== SCRATCHPAD_PATH))].slice(0, 250)
    : [];
}

/** How many entries the file holds, for refusing a save that would drop the ones the panel could not read. */
export function libraryEntryCount(text: string): number {
  return parseLibraryFile(text, true).length;
}

/**
 * The library file with entries removed by index and new entries appended. Entries the panel did
 * not change are written back as the file had them, so a save never drops or rewrites shapes the
 * panel parsed only in part (remote images, unknown attributes, long titles).
 */
export function editLibraryFile(text: string, remove: readonly number[], add: readonly LibraryEntry[]): string {
  const raw = parseLibraryFile(text, true);
  const drop = new Set(remove);
  return wrapLibrary([...raw.filter((_, i) => !drop.has(i)), ...add.map(stockEntry)]);
}
