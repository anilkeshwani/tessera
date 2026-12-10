export interface Clip {
  writeText(text: string): Promise<void>;
  readText(): Promise<string>;
}

/**
 * Copies a secret and empties the clipboard `ms` later if it still holds that secret. `mayRead`
 * says whether reading the clipboard is already allowed; where it is not, nothing is read or
 * cleared, because the read would raise a permission prompt and Tessera cannot tell whether the
 * user copied something else since.
 */
export async function copySecret(text: string, clip: Clip, ms: number, mayRead: () => Promise<boolean> = async () => true): Promise<void> {
  await clip.writeText(text);
  setTimeout(() => {
    void mayRead()
      .then((ok) => (ok ? clip.readText() : undefined))
      .then((now) => (now === text ? clip.writeText('') : undefined))
      .catch(() => {});
  }, ms);
}

/** True when this page may read the clipboard without asking (Electron, or a browser permission already granted). */
export function clipboardReadable(): Promise<boolean> {
  if ((window as { tesseraNative?: unknown }).tesseraNative) return Promise.resolve(true);
  return navigator.permissions.query({ name: 'clipboard-read' as PermissionName }).then(
    (p) => p.state === 'granted',
    () => false,
  );
}
