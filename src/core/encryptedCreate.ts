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
