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

/** Consumes the stash: its state if it is newer than the file (`fileMtime`, 0 when absent) and `valid`, else null. */
export function takeStash<T>(key: string, fileMtime: number, valid: (v: T) => boolean): T | null {
  let stash: Stash<T> | null = null;
  try {
    stash = JSON.parse(localStorage.getItem(key) ?? 'null') as Stash<T> | null;
    localStorage.removeItem(key);
  } catch {
    return null;
  }
  return stash && typeof stash.t === 'number' && stash.t > fileMtime && stash.v != null && valid(stash.v) ? stash.v : null;
}
