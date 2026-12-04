/**
 * Settled graph layouts in IndexedDB, one record per key (vault and graph scope), so reopening the
 * graph starts from its last layout. Every call fails soft: no IndexedDB (tests, private modes)
 * simply means no cache.
 */
export interface StoredLayout {
  /** `graphHash` of the ids and links the positions belong to. */
  hash: string;
  ids: string[];
  /** Interleaved x, y per id. */
  pos: Float32Array;
  /** Interleaved pinned x, y per id, NaN for free nodes; null when nothing is pinned. */
  pins: Float32Array | null;
  /** JSON of the force parameters the layout settled under. */
  params: string;
}

const DB = 'tessera-graph-layout';
const STORE = 'layouts';
let dbPromise: Promise<IDBDatabase | null> | null = null;

/** Opens the database ahead of the first graph so the first lookup does not pay for it. */
export function warmLayoutCache(): void {
  void open();
}

function open(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  dbPromise ??= new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

export async function loadLayout(key: string): Promise<StoredLayout | null> {
  const db = await open();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const req = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
      req.onsuccess = () => {
        const v = req.result as StoredLayout | undefined;
        resolve(v && typeof v.hash === 'string' && Array.isArray(v.ids) && v.pos instanceof Float32Array && v.pos.length === v.ids.length * 2 ? v : null);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveLayout(key: string, value: StoredLayout): Promise<void> {
  const db = await open();
  if (!db) return;
  try {
    db.transaction(STORE, 'readwrite').objectStore(STORE).put(value, key);
  } catch {
    // Quota or a closing database: the cache is optional.
  }
}

export async function clearLayout(key: string): Promise<void> {
  const db = await open();
  if (!db) return;
  try {
    db.transaction(STORE, 'readwrite').objectStore(STORE).delete(key);
  } catch {
    // Optional cache.
  }
}
