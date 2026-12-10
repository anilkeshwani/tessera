import dayjs from 'dayjs';
import type { Settings } from '@/core/settings';
import type { Vault, VaultEntry } from '@/core/vault';
import { attachmentFolder, existingAttachmentFolder } from '@/core/attachmentPath';
import { encryptedAttachmentFolder } from '@/core/encryptedCreate';
import { basename, extname, IMAGE_EXTS, joinPath, normalizePath, stem } from '@/core/path';

export const DEFAULT_NAME_PATTERN = '{{notename}} {{date:YYYYMMDD-HHmmss}}';

export function cleanAttachmentName(name: string): string {
  return name.replace(/[\\/:*?"<>|#^[\]\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '') || 'Attachment';
}

export function attachmentName(pattern: string, original: string, source: string, n: number, date = new Date()): string {
  const expanded = pattern.replace(/\{\{(notename|original|n|date:([^}]+))\}\}/g, (_, key: string, format: string) => {
    if (key === 'notename') return stem(source) || 'Untitled';
    if (key === 'original') return stem(basename(original));
    if (key === 'n') return String(n);
    return dayjs(date).format(format);
  });
  return cleanAttachmentName(expanded);
}

export function namedAttachmentPath(vault: Vault, files: Settings['files'], original: string, source: string, origin?: 'paste' | 'drop' | 'recording', date = new Date(), destination?: string): string {
  // A destination is a folder the user dropped onto in the file list, which is no attachment of the open note.
  const requestedFolder = normalizePath(destination ?? encryptedAttachmentFolder(source, attachmentFolder(files, source)));
  const folder = existingAttachmentFolder(vault, requestedFolder);
  if (folder.split('/').some((part) => part.startsWith('.'))) throw new Error('Choose a visible attachment folder inside the vault.');
  const dot = basename(original).lastIndexOf('.');
  const ext = dot > 0 ? cleanAttachmentName(basename(original).slice(dot + 1)) : '';
  const rename = (origin === 'paste' && IMAGE_EXTS.has(extname(original))) || (origin === 'drop' && files.renameDroppedAttachments);
  const pattern = files.attachmentNamePattern?.trim() || DEFAULT_NAME_PATTERN;
  for (let n = 1; ; n++) {
    let base = rename ? attachmentName(pattern, original, source, n, date) : cleanAttachmentName(stem(basename(original)));
    if (n > 1 && (!rename || !pattern.includes('{{n}}'))) base += ` ${n}`;
    const path = joinPath(folder, base + (ext ? `.${ext}` : ''));
    if (!vault.findCaseInsensitive(path)) return path;
  }
}

export async function saveAttachment(vault: Vault, files: Settings['files'], original: string, data: Uint8Array, source: string, origin?: 'paste' | 'drop' | 'recording', destination?: string): Promise<VaultEntry> {
  const path = namedAttachmentPath(vault, files, original, source, origin, new Date(), destination);
  return vault.create(path, data);
}
