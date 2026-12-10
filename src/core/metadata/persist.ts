import { createStore, delMany, promisifyRequest, setMany, type UseStore } from 'idb-keyval';
import type { PackedCache } from './packed';

/** `c.b[0]` records the pack format so older data can be parsed again. */
export interface Persisted {
  m: number;
  s: number;
  v: number;
  c: PackedCache;
}

/** Persisted entries read per IndexedDB request so each task deserializes a bounded batch. */
const LOAD_CHUNK = 1000;

export function openPersistStore(vaultName: string): UseStore {
  return createStore(`tessera-metadata:${vaultName}`, 'files');
}

export async function readPersisted(store: UseStore, out: Map<string, Persisted>): Promise<void> {
  let after: IDBValidKey | null = null;
  for (;;) {
    const range: IDBKeyRange | null = after === null ? null : IDBKeyRange.lowerBound(after, true);
    const [keys, values]: [IDBValidKey[], unknown[]] = await store('readonly', (s) =>
      Promise.all([promisifyRequest(s.getAllKeys(range, LOAD_CHUNK)), promisifyRequest(s.getAll(range, LOAD_CHUNK))]),
    );
    keys.forEach((key, i) => {
      const value = values[i] as Persisted;
      if (value && typeof value === 'object' && value.c) out.set(key as string, value);
    });
    if (keys.length < LOAD_CHUNK) return;
    after = keys[keys.length - 1];
  }
}

export async function writePersisted(store: UseStore, queue: ReadonlyMap<string, Persisted | null>): Promise<void> {
  const sets: [string, Persisted][] = [];
  const deletes: string[] = [];
  for (const [path, value] of queue) {
    if (value) sets.push([path, value]);
    else deletes.push(path);
  }
  for (let i = 0; i < sets.length; i += 500) await setMany(sets.slice(i, i + 500), store);
  if (deletes.length) await delMany(deletes, store);
}
