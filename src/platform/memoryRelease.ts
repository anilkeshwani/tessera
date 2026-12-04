import type { App } from '@/core/app';
import { metadataSettled } from '@/core/metadata';
import { searchNextWrite, searchSettled } from '@/core/search';

/**
 * V8 leaves the garbage of the initial index (note text read over IPC, parse results, persistence
 * buffers) uncollected at idle, about 200 MB of renderer footprint on a 10,000-note vault. Once indexing,
 * the persist flush, the search load and the search index's own write are done, ask for it back once.
 * The write can be skipped or never finish, so it is waited for at most SEARCH_WRITE_WAIT_MS.
 */
const SEARCH_WRITE_WAIT_MS = 20_000;

export async function releaseAfterIndexing(app: App, native: NonNullable<Window['tesseraNative']>, disposed: () => boolean): Promise<boolean> {
  if (!native.releaseMemory) return false;
  try {
    await metadataSettled(app.metadata);
    await Promise.race([searchSettled(app.search), new Promise((r) => setTimeout(r, SEARCH_WRITE_WAIT_MS))]);
  } catch {
    return false;
  }
  if (disposed()) return false;
  native.releaseMemory();
  return true;
}

/**
 * A sync or checkout that changes many notes leaves the same kind of garbage as the initial index, and the
 * search index rewrites itself after it. After 2,000 changed notes on a 25,000-note vault, a release took
 * the footprint from 491 to 446 MB and held the page's main thread for about 5 ms. So once BURST_NOTES
 * notes have been re-parsed, release again after BURST_QUIET_MS without further changes and the search
 * index's next write (waited for at most SEARCH_WRITE_WAIT_MS). Smaller edits are left to V8.
 */
const BURST_NOTES = 500;
const BURST_QUIET_MS = 5_000;

export function releaseAfterBursts(app: App, native: NonNullable<Window['tesseraNative']>): () => void {
  let changed = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let written: Promise<unknown> | undefined;
  let disposed = false;
  const release = async () => {
    const write = written!;
    changed = 0;
    timer = undefined;
    written = undefined;
    await Promise.race([write, new Promise((r) => setTimeout(r, SEARCH_WRITE_WAIT_MS))]);
    if (!disposed) native.releaseMemory?.();
  };
  const off = app.metadata.on('changed', () => {
    changed++;
    clearTimeout(timer);
    if (changed < BURST_NOTES) return;
    written ??= searchNextWrite(app.search);
    timer = setTimeout(() => void release(), BURST_QUIET_MS);
  });
  // Edits spread over a long session should not add up to a burst.
  const decay = setInterval(() => {
    if (!timer) changed = 0;
  }, 60_000);
  return () => {
    disposed = true;
    off();
    clearTimeout(timer);
    clearInterval(decay);
  };
}
