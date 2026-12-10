/**
 * A synchronous copy of state for page unload. Files are written through async stores (OPFS, native
 * bridge) that the page can outlive only by a few milliseconds, so `pagehide` also leaves the state
 * in localStorage and the next start keeps whichever copy is newer than the file.
 */
interface Stash<T> {
  t: number;
  v: T;
}

/** Stores `snapshot()` when `isDirty()`; returns the function that stops listening. */
export function installStash<T>(key: () => string, isDirty: () => boolean, snapshot: () => T): () => void {
  const onHide = () => {
    if (!isDirty()) return;
    try {
      localStorage.setItem(key(), JSON.stringify({ t: Date.now(), v: snapshot() } satisfies Stash<T>));
    } catch {
      // Full or unavailable storage leaves the async save as the only copy.
    }
  };
  window.addEventListener('pagehide', onHide);
  return () => window.removeEventListener('pagehide', onHide);
}

/**
 * The stash's state if it is newer than the file (`fileMtime`, 0 when absent) and `valid`, else null.
 * A stash that is used stays until the next successful write of the file (`dropStash`), so a start that
 * dies before saving still finds it; one that is stale or invalid is removed.
 */
export function takeStash<T>(key: string, fileMtime: number, valid: (v: T) => boolean): T | null {
  try {
    const stash = JSON.parse(localStorage.getItem(key) ?? 'null') as Stash<T> | null;
    if (stash && typeof stash.t === 'number' && stash.t > fileMtime && stash.v != null && valid(stash.v)) return stash.v;
    localStorage.removeItem(key);
  } catch {
    // Unreadable or blocked storage: nothing to apply.
  }
  return null;
}
