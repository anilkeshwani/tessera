import type { Settings } from './settings';
import type { Vault } from './vault';
import { basename, dirname, joinPath, normalizePath, stem } from './path';

export function attachmentFolder(files: Settings['files'], source: string): string {
  const pattern = files.attachmentFolder || (files.attachmentLocation === 'note' ? 'attachments/{{notename}}' : files.attachmentLocation === 'subfolder' ? 'attachments' : '');
  const folder = pattern.replace(/\{\{notename\}\}/g, stem(source));
  if (files.attachmentLocation === 'current') return dirname(source);
  if (files.attachmentLocation === 'subfolder') return joinPath(dirname(source), folder);
  if (files.attachmentLocation === 'folder' || files.attachmentLocation === 'note') return normalizePath(folder);
  return '';
}

export function existingAttachmentFolder(vault: Vault, folder: string): string {
  for (let parent = folder; parent; parent = dirname(parent)) {
    const entry = vault.findCaseInsensitive(parent);
    if (entry?.isFolder) return entry.path + folder.slice(parent.length);
  }
  return folder;
}

export function attachmentPath(vault: Vault, files: Settings['files'], name: string, source: string): string {
  const file = basename(name);
  const dot = file.lastIndexOf('.');
  return vault.availablePath(existingAttachmentFolder(vault, attachmentFolder(files, source)), stem(file), dot > 0 ? file.slice(dot + 1) : '');
}
