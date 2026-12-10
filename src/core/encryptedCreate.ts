/**
 * New notes inside an unlocked folder lock are written encrypted from the first byte. The
 * encryption feature installs a creator; code that makes notes asks it before writing plaintext.
 * Returns the path of the encrypted note, or null when `path` is not inside an unlocked lock.
 */
type Creator = (path: string, text: string) => Promise<string> | null;

let creator: Creator | undefined;

export function setEncryptedCreator(fn: Creator | undefined): void {
  creator = fn;
}

export function createEncrypted(path: string, text: string): Promise<string> | null {
  return creator?.(path, text) ?? null;
}

/**
 * Where an attachment added to the note `source` goes, given the folder the settings chose. For an
 * encrypted note the encryption feature answers with a folder inside the note's lock, so the
 * attachment is encrypted too, or throws when there is none.
 */
type AttachmentFolder = (source: string, folder: string) => string;

let attachment: AttachmentFolder | undefined;

export function setEncryptedAttachmentFolder(fn: AttachmentFolder | undefined): void {
  attachment = fn;
}

export function encryptedAttachmentFolder(source: string, folder: string): string {
  if (attachment) return attachment(source, folder);
  // An encrypted note is open only while the feature runs; without it nothing may be written for one.
  if (/\.age$/i.test(source)) throw new Error('Encryption did not start, so Tessera adds no attachment to an encrypted note.');
  return folder;
}
