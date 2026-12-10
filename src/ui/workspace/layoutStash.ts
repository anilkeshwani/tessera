import type { SavedWorkspace } from './workspace';

/**
 * A synchronous copy of the layout for page unload. The layout file is written through an async
 * store (OPFS, native bridge) that the page can outlive only by a few milliseconds, so `pagehide`
 * also leaves the layout in localStorage and the next start keeps whichever copy is newer.
 */
interface Stash {
  t: number;
  ws: SavedWorkspace;
}

/** Stores the layout when it has unsaved changes; returns the function that stops listening. */
export function installLayoutStash(key: () => string, isDirty: () => boolean, snapshot: () => SavedWorkspace): () => void {
  const onHide = () => {
    if (!isDirty()) return;
    try {
      localStorage.setItem(key(), JSON.stringify({ t: Date.now(), ws: snapshot() } satisfies Stash));
    } catch {
      // Full or unavailable storage leaves the async save as the only copy.
    }
  };
  window.addEventListener('pagehide', onHide);
  return () => window.removeEventListener('pagehide', onHide);
}

/** Consumes the stash: its layout if it is newer than the file (`fileMtime`, 0 when absent), else null. */
export function takeLayoutStash(key: string, fileMtime: number): SavedWorkspace | null {
  let stash: Stash | null = null;
  try {
    stash = JSON.parse(localStorage.getItem(key) ?? 'null') as Stash | null;
    localStorage.removeItem(key);
  } catch {
    return null;
  }
  return stash && typeof stash.t === 'number' && stash.t > fileMtime && stash.ws?.version === 1 ? stash.ws : null;
}
