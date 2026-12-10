export interface Clip {
  writeText(text: string): Promise<void>;
  readText(): Promise<string>;
}

/**
 * Copies a secret and empties the clipboard `ms` later if it still holds that secret. Where the
 * clipboard cannot be read back (some browsers refuse), nothing is cleared: Tessera cannot tell
 * whether the user copied something else since.
 */
export async function copySecret(text: string, clip: Clip, ms: number): Promise<void> {
  await clip.writeText(text);
  setTimeout(() => {
    void clip
      .readText()
      .then((now) => (now === text ? clip.writeText('') : undefined))
      .catch(() => {});
  }, ms);
}
