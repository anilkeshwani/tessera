import { basename, dirname, joinPath } from './path';
import type { Settings } from './settings';
import type { Vault } from './vault';

type Files = Settings['files'];

export function folderNotePath(folder: string, files: Files): string {
  return joinPath(folder, files.folderNoteName === 'index' ? 'index.md' : `${basename(folder)}.md`);
}

export function folderNote(vault: Vault, files: Files, folder: string): string | null {
  if (!folder || files.folderNotes === false) return null;
  const entry = vault.findCaseInsensitive(folderNotePath(folder, files));
  return entry && !entry.isFolder ? entry.path : null;
}

export function folderForNote(vault: Vault, files: Files, path: string): string | null {
  const folder = dirname(path);
  return folder && folderNote(vault, files, folder) === path ? folder : null;
}

export function hiddenFolderNote(vault: Vault, files: Files, path: string): boolean {
  return files.hideFolderNote !== false && folderForNote(vault, files, path) !== null;
}
