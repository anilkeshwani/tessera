import type { App } from './app';
import type { FileManager } from './files';
import { basename, dirname, joinPath, normalizePath } from './path';
import type { VaultEntry } from './vault';
import { attachmentPath } from './attachmentPath';

export function createFileManager(app: Pick<App, 'vault' | 'metadata' | 'settings' | 'ui'>): FileManager {
  const { vault, settings } = app;
  const files = () => settings.store.files;
  let creating: Promise<unknown> = Promise.resolve();
  let saving: Promise<unknown> = Promise.resolve();

  async function ensureFolder(folder: string): Promise<void> {
    if (folder && !vault.exists(folder)) await vault.createFolder(folder);
  }

  const fm: FileManager = {
    async rename(path, newPath, opts) {
      if (files().attachmentsFollowNote) {
        const { renameWithAttachments } = await import('../features/attachments/follow');
        return renameWithAttachments(app, path, newPath, opts?.detachFolderNote);
      }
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
      return attachmentPath(vault, files(), fileName, sourcePath);
    },

    async saveAttachment(fileName, data, sourcePath, origin, folder) {
      const next = saving.then(async () => {
        const { saveAttachment } = await import('../features/attachments/save');
        return saveAttachment(vault, files(), fileName, data, sourcePath, origin, folder);
      });
      saving = next.catch(() => {});
      return next;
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
