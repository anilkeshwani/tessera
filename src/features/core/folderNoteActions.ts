import type { App } from '@/core/app';
import { folderNote, folderNotePath } from '@/core/folderNotes';
import { basename, stem } from '@/core/path';
import type { MenuItem } from '@/ui/api';

export function folderNoteMenu(app: App, folder: string): MenuItem[] {
  const note = folderNote(app.vault, app.settings.store.files, folder);
  const run = (action: () => Promise<unknown>) => () => {
    void action().catch((err) => app.ui.notice(`Could not change the folder note: ${(err as Error).message}`, { kind: 'error' }));
  };
  if (!note) return [{ label: 'Create folder note', icon: 'file-plus', onClick: run(async () => {
    const existing = folderNote(app.vault, app.settings.store.files, folder);
    if (existing) return app.workspace.openFile(existing);
    const path = folderNotePath(folder, app.settings.store.files);
    if (app.vault.findCaseInsensitive(path)) throw new Error(`"${path}" already exists`);
    const entry = await app.files.createNote({ folder, name: basename(path), sourcePath: app.workspace.activeFile() });
    return app.workspace.openFile(entry.path);
  }) }];
  return [
    { label: 'Open folder note', icon: 'folder-open', onClick: run(() => app.workspace.openFile(note)) },
    { label: 'Detach folder note', icon: 'unlink', onClick: run(async () => {
      const path = app.vault.availablePath(folder, `${stem(note)} note`, 'md');
      await app.files.rename(note, path, { detachFolderNote: true });
    }) },
    { label: 'Delete folder note', icon: 'trash-2', danger: true, onClick: run(() => app.files.delete(note)) },
  ];
}
