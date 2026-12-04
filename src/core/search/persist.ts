import { createStore, get, set } from 'idb-keyval';
import type { IndexSnapshot } from './core';

export interface SnapshotStore {
  load(): Promise<IndexSnapshot | undefined>;
  save(snap: IndexSnapshot): Promise<void>;
}

/** The persisted search index of one vault, in IndexedDB, or null where IndexedDB is missing. */
export function openSnapshotStore(vaultName: string): SnapshotStore | null {
  if (typeof indexedDB === 'undefined') return null;
  try {
    const store = createStore(`tessera-search:${vaultName}`, 'index');
    return {
      load: () => get<IndexSnapshot>('snapshot', store),
      save: (snap) => set('snapshot', snap, store),
    };
  } catch {
    return null;
  }
}
