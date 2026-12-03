/**
 * Minimal stand-ins used by bootstrap when a core service cannot be constructed (for example
 * while it is still a stub). They keep the shell usable: notes open, save, rename and delete.
 */
import type { FileManager } from '@/core/files';
import type { MetadataCache, MetadataEvents } from '@/core/metadata/types';
import type { SearchEngine, SearchResult } from '@/core/search/types';
import type { SettingsStore } from '@/core/settings';
import type { Vault, VaultEntry } from '@/core/vault';
import type { UiApi } from './api';
import { basename, dirname, extname, joinPath, sanitizeFileName, stem } from '@/core/path';

export function fallbackMetadata(vault: Vault): MetadataCache {
  const handlers = new Map<string, Set<(...a: unknown[]) => void>>();
  const empty = new Map();
  return {
    on<K extends keyof MetadataEvents>(name: K, fn: (...args: MetadataEvents[K]) => void) {
      let s = handlers.get(name);
      if (!s) handlers.set(name, (s = new Set()));
      s.add(fn as never);
      return () => s!.delete(fn as never);
    },
    ready: Promise.resolve(),
    start: async (onProgress) => onProgress?.({ done: 1, total: 1 }),
    dispose() {},
    getCache: () => undefined,
    allTags: () => [],
    aliases: () => [],
    resolve(linkpath) {
      const e = vault.findCaseInsensitive(linkpath) ?? vault.findCaseInsensitive(`${linkpath}.md`);
      if (e && !e.isFolder) return e.path;
      const name = basename(linkpath).toLowerCase();
      return vault.markdownFiles().find((f) => f.stem.toLowerCase() === name)?.path ?? null;
    },
    resolvedLinks: empty,
    unresolvedLinks: empty,
    backlinks: () => [],
    backlinksToUnresolved: () => [],
    tagCounts: () => new Map(),
    filesWithTag: () => [],
    propertyNames: () => new Map(),
    propertyValues: () => [],
    generateLink: (target, _source, subpath = '', alias) => `[[${stem(target)}${subpath}${alias ? `|${alias}` : ''}]]`,
  };
}

/** Name-only search, enough for a usable search pane before the real engine exists. */
export function fallbackSearch(vault: Vault): SearchEngine {
  return {
    async search(query) {
      const q = query.trim().toLowerCase();
      if (!q) return [];
      const out: SearchResult[] = [];
      for (const f of vault.files()) if (f.path.toLowerCase().includes(q)) out.push({ path: f.path, score: 1, nameMatch: true, matches: [] });
      return out.slice(0, 500);
    },
    validate: () => null,
  };
}

export function fallbackFileManager(vault: Vault, settings: SettingsStore, ui: UiApi): FileManager {
  const fm: FileManager = {
    async rename(path, newPath) {
      await vault.rename(path, newPath);
      return 0;
    },
    async delete(path) {
      const entry = vault.get(path);
      if (!entry) return false;
      if (settings.store.files.confirmDelete) {
        const ok = await ui.confirm({
          title: `Delete "${entry.name}"?`,
          message: entry.isFolder ? 'The folder and everything in it will be deleted.' : undefined,
          confirmLabel: 'Delete',
          danger: true,
        });
        if (!ok) return false;
      }
      await vault.delete(path, settings.store.files.trash);
      return true;
    },
    newNoteFolder(sourcePath) {
      const f = settings.store.files;
      if (f.newFileLocation === 'folder') return f.newFileFolder;
      if (f.newFileLocation === 'current' && sourcePath) return dirname(sourcePath);
      return '';
    },
    async createNote(opts) {
      const folder = opts?.folder ?? fm.newNoteFolder(opts?.sourcePath);
      const name = sanitizeFileName(opts?.name ?? 'Untitled') || 'Untitled';
      const path = vault.availablePath(folder, name, 'md');
      return vault.create(path, opts?.content ?? '');
    },
    attachmentPath(fileName, sourcePath) {
      const f = settings.store.files;
      let folder = '';
      if (f.attachmentLocation === 'folder') folder = f.attachmentFolder;
      else if (f.attachmentLocation === 'current') folder = dirname(sourcePath);
      else if (f.attachmentLocation === 'subfolder') folder = joinPath(dirname(sourcePath), f.attachmentFolder || 'attachments');
      return vault.availablePath(folder, stem(fileName), extname(fileName));
    },
    async saveAttachment(fileName, data, sourcePath): Promise<VaultEntry> {
      return vault.create(fm.attachmentPath(fileName, sourcePath), data);
    },
    async append(path, text) {
      if (vault.exists(path)) await vault.process(path, (t) => t + text);
      else await vault.create(path, text);
    },
    async processFrontmatter() {
      throw new Error('Frontmatter editing is not available yet');
    },
  };
  return fm;
}
