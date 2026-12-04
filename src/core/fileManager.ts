import type { App } from './app';
import type { FileManager } from './files';
import { basename, dirname, joinPath, normalizePath } from './path';
import type { VaultEntry } from './vault';

export function createFileManager(app: Pick<App, 'vault' | 'metadata' | 'settings' | 'ui'>): FileManager {
  const { vault, settings } = app;
  const files = () => settings.store.files;
  let creating: Promise<unknown> = Promise.resolve();

  async function ensureFolder(folder: string): Promise<void> {
    if (folder && !vault.exists(folder)) await vault.createFolder(folder);
  }

  const fm: FileManager = {
    async rename(path, newPath, opts) {
      const { renameFile } = await import('./fileRename');
      return renameFile(app, path, newPath, opts?.detachFolderNote);
    },

    async delete(path) {
      const entry = vault.get(path);
      if (!entry) return false;
      if (files().confirmDelete) {
        const ok = await app.ui.confirm({
          title: entry.isFolder ? 'Delete folder' : 'Delete file',
          message: entry.isFolder ? `Delete "${entry.name}" and everything in it?` : `Delete "${entry.name}"?`,
          confirmLabel: 'Delete',
          danger: true,
        });
        if (!ok) return false;
      }
      await vault.delete(path, files().trash);
      return true;
    },

    newNoteFolder(sourcePath) {
      const f = files();
      if (f.newFileLocation === 'current') return sourcePath ? dirname(sourcePath) : '';
      if (f.newFileLocation === 'folder') return normalizePath(f.newFileFolder);
      return '';
    },

    async createNote(opts = {}) {
      const job = creating.then(async () => (await import('@/features/workflow/templates/createNote')).createNote(app, fm, opts));
      creating = job.catch(() => {});
      return job;
    },

    attachmentPath(fileName, sourcePath) {
      const f = files();
      let folder = '';
      if (f.attachmentLocation === 'folder') folder = normalizePath(f.attachmentFolder);
      else if (f.attachmentLocation === 'current') folder = dirname(sourcePath);
      else if (f.attachmentLocation === 'subfolder') folder = joinPath(dirname(sourcePath), f.attachmentFolder || 'attachments');
      const name = basename(fileName);
      const dot = name.lastIndexOf('.');
      const base = dot > 0 ? name.slice(0, dot) : name;
      const ext = dot > 0 ? name.slice(dot + 1) : '';
      return vault.availablePath(folder, base, ext);
    },

    async saveAttachment(fileName, data, sourcePath): Promise<VaultEntry> {
      const path = fm.attachmentPath(fileName, sourcePath);
      await ensureFolder(dirname(path));
      return vault.create(path, data);
    },

    async append(path, text) {
      if (!vault.get(path)) {
        await ensureFolder(dirname(path));
        await vault.create(path, text);
        return;
      }
      await vault.process(path, (old) => (old && !old.endsWith('\n') ? `${old}\n${text}` : old + text));
    },

    async processFrontmatter(path, fn) {
      const { updateFrontmatter } = await import('./frontmatter');
      await vault.process(path, (text) => updateFrontmatter(text, fn));
    },
  };
  return fm;
}
