import type { App } from '@/core/app';
import { folderNote } from '@/core/folderNotes';
import type { OpenOptions } from '@/ui/api';
import type { WorkspaceImpl } from './workspace';

export async function openFolderLink(app: App, path: string, opts: OpenOptions) {
  const note = folderNote(app.vault, app.settings.store.files, path);
  if (note) return app.workspace.openFile(note, opts);
  (app.workspace as WorkspaceImpl).revealInExplorer?.(path);
  return null;
}
