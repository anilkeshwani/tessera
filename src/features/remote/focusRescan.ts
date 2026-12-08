/** Fewest milliseconds between two rescans that window focus triggers. */
export const FOCUS_RESCAN_MIN_MS = 10_000;

/**
 * Returns the handler for the window's focus event: it asks for a rescan when `isConnected()` is true and
 * the last one started at least `minMs` ago. A refused focus does not move the clock.
 */
export function createFocusRescan(opts: { isConnected: () => boolean; rescan: () => Promise<void> | void; now?: () => number; minMs?: number }): () => void {
  const now = opts.now ?? Date.now;
  const minMs = opts.minMs ?? FOCUS_RESCAN_MIN_MS;
  let last = -Infinity;
  return () => {
    if (!opts.isConnected()) return;
    const t = now();
    if (t - last < minMs) return;
    last = t;
    void Promise.resolve(opts.rescan()).catch((err) => console.warn('remote rescan failed', err));
  };
}
