export interface LockSaveDeps {
  /** Saves the open editor of `path`; rejects when the note cannot be saved. */
  flush(path: string): Promise<void>;
  /** The editor's text of `path`, if it is open. */
  text(path: string): string | undefined;
  /** Writes `text` as a new encrypted note beside `path`, under the same lock. Resolves with its path. */
  keep(path: string, text: string): Promise<string>;
  /** A message that stays until the user dismisses it. */
  notice(message: string): void;
  name(path: string): string;
}

/**
 * Saves the open notes of a lock before its key is dropped. A manual lock that cannot save a note
 * answers false and the lock stays open, so the user can fix it. An automatic lock (idle, sleep,
 * "Lock all") always goes ahead: the unsaved text is first written as an encrypted copy beside the
 * note, which needs only the lock's public keys, so neither the edit nor the lock is given up.
 */
export async function saveBeforeLock(paths: string[], d: LockSaveDeps, manual: boolean): Promise<boolean> {
  let ok = true;
  for (const path of paths) {
    try {
      await d.flush(path);
    } catch (err) {
      console.warn('saving before lock failed', err);
      if (manual) {
        d.notice(`“${d.name(path)}” could not be saved, so it stays unlocked. Fix the problem or copy your text, then lock again.`);
        ok = false;
        continue;
      }
      const text = d.text(path);
      if (text === undefined) continue;
      try {
        const copy = await d.keep(path, text);
        d.notice(`“${d.name(path)}” could not be saved before it locked. Your text is in the encrypted copy “${d.name(copy)}” beside it.`);
      } catch (err2) {
        console.warn('keeping the unsaved text failed', err2);
        d.notice(`“${d.name(path)}” could not be saved before it locked, and no copy could be written. The last edits are lost.`);
      }
    }
  }
  return ok;
}
