import type { DeviceRecords } from './service';

/** Per-device pins and save counters in IndexedDB, outside the vault. No names, no content. */
export async function idbRecords(cacheName: string): Promise<DeviceRecords> {
  const idb = await import('idb-keyval');
  const store = idb.createStore(`tessera-encryption:${cacheName}`, 'records');
  type Pin = { pin: string; generation: number; root: string };
  return {
    pin: (uid) => idb.get<Pin>(`pin:${uid}`, store),
    setPin: (uid, v) => idb.set(`pin:${uid}`, v, store),
    async pins() {
      const out: { uid: string; root: string }[] = [];
      for (const [k, v] of await idb.entries<string, Pin>(store)) if (String(k).startsWith('pin:') && v.root) out.push({ uid: String(k).slice(4), root: v.root });
      return out;
    },
    seq: (id) => idb.get<number>(`seq:${id}`, store),
    setSeq: (id, n) => idb.set(`seq:${id}`, n, store),
  };
}

/** Deletes the file recovery snapshots of `path`, which hold its plaintext from before encryption. */
export async function purgeRecoverySnapshots(cacheName: string, path: string): Promise<number> {
  const idb = await import('idb-keyval');
  const store = idb.createStore(`tessera-file-recovery:${cacheName}`, 'snapshots');
  const prefix = `${path}\u0000`;
  const keys = (await idb.keys(store)).map(String).filter((k) => k.startsWith(prefix));
  if (keys.length) await idb.delMany(keys, store);
  return keys.length;
}
