/** Minimal async key-value surface, so the logic runs against IndexedDB in the app and a Map in tests. */
export interface KvStore {
  get(key: string): Promise<Snapshot | undefined>;
  set(key: string, value: Snapshot): Promise<void>;
  del(key: string): Promise<void>;
  keys(): Promise<string[]>;
  clear(): Promise<void>;
}

export interface Snapshot {
  path: string;
  /** Milliseconds since epoch. */
  ts: number;
  text: string;
}

export interface SnapshotMeta {
  path: string;
  ts: number;
}

const SEP = '\u0000';

export const snapshotKey = (path: string, ts: number): string => `${path}${SEP}${String(ts).padStart(14, '0')}`;

export function parseSnapshotKey(key: string): SnapshotMeta | null {
  const i = key.lastIndexOf(SEP);
  if (i < 0) return null;
  const ts = Number(key.slice(i + 1));
  return Number.isFinite(ts) ? { path: key.slice(0, i), ts } : null;
}

export function memoryKv(): KvStore {
  const m = new Map<string, Snapshot>();
  return {
    get: async (k) => m.get(k),
    set: async (k, v) => void m.set(k, v),
    del: async (k) => void m.delete(k),
    keys: async () => [...m.keys()],
    clear: async () => m.clear(),
  };
}

/** IndexedDB store named per vault. Loaded lazily so tests and non-browser code never touch it. */
export async function idbKv(vaultName: string): Promise<KvStore> {
  const idb = await import('idb-keyval');
  const store = idb.createStore(`tessera-file-recovery:${vaultName}`, 'snapshots');
  return {
    get: (k) => idb.get<Snapshot>(k, store),
    set: (k, v) => idb.set(k, v, store),
    del: (k) => idb.del(k, store),
    keys: async () => (await idb.keys(store)).map(String),
    clear: () => idb.clear(store),
  };
}

export interface RecoveryOptions {
  intervalMs: number;
  keepDays: number;
}

/**
 * Snapshot history of Markdown files. `record` keeps at most one snapshot per path per interval and
 * skips text identical to the newest snapshot.
 */
export class SnapshotStore {
  private lastTs = new Map<string, number>();
  private index: SnapshotMeta[] | null = null;

  constructor(private kv: KvStore) {}

  private async load(): Promise<SnapshotMeta[]> {
    if (!this.index) {
      this.index = (await this.kv.keys()).map(parseSnapshotKey).filter((m): m is SnapshotMeta => !!m);
      for (const m of this.index) if (m.ts > (this.lastTs.get(m.path) ?? 0)) this.lastTs.set(m.path, m.ts);
    }
    return this.index;
  }

  /** Stores a snapshot unless one was taken within the interval. Returns true when stored. */
  async record(path: string, text: string, now: number, opts: RecoveryOptions): Promise<boolean> {
    await this.load();
    const last = this.lastTs.get(path);
    if (last !== undefined && now - last < opts.intervalMs) return false;
    if (last !== undefined) {
      const prev = await this.kv.get(snapshotKey(path, last));
      if (prev && prev.text === text) return false;
    }
    await this.kv.set(snapshotKey(path, now), { path, ts: now, text });
    this.lastTs.set(path, now);
    this.index!.push({ path, ts: now });
    return true;
  }

  /** Snapshot times of one file, newest first. */
  async history(path: string): Promise<SnapshotMeta[]> {
    return (await this.load()).filter((m) => m.path === path).sort((a, b) => b.ts - a.ts);
  }

  /** Paths with snapshots and their newest snapshot time, newest first. */
  async paths(): Promise<SnapshotMeta[]> {
    const newest = new Map<string, number>();
    for (const m of await this.load()) if (m.ts > (newest.get(m.path) ?? 0)) newest.set(m.path, m.ts);
    return [...newest].map(([path, ts]) => ({ path, ts })).sort((a, b) => b.ts - a.ts);
  }

  async get(path: string, ts: number): Promise<Snapshot | undefined> {
    return this.kv.get(snapshotKey(path, ts));
  }

  /** Drops snapshots older than `keepDays`. Returns how many were removed. */
  async prune(now: number, keepDays: number): Promise<number> {
    const index = await this.load();
    const cutoff = now - keepDays * 86_400_000;
    const old = index.filter((m) => m.ts < cutoff);
    for (const m of old) await this.kv.del(snapshotKey(m.path, m.ts));
    this.index = index.filter((m) => m.ts >= cutoff);
    return old.length;
  }

  /** Moves the history of a renamed file to its new path. */
  async rename(from: string, to: string): Promise<void> {
    for (const m of await this.history(from)) {
      const snap = await this.get(from, m.ts);
      if (!snap) continue;
      await this.kv.set(snapshotKey(to, m.ts), { ...snap, path: to });
      await this.kv.del(snapshotKey(from, m.ts));
      const entry = this.index!.find((x) => x.path === from && x.ts === m.ts);
      if (entry) entry.path = to;
    }
    const t = this.lastTs.get(from);
    if (t !== undefined) {
      this.lastTs.set(to, Math.max(t, this.lastTs.get(to) ?? 0));
      this.lastTs.delete(from);
    }
  }

  /** Deletes every snapshot of `path`; encrypting a note calls this so its old plaintext is gone. */
  async remove(path: string): Promise<number> {
    const mine = (await this.load()).filter((m) => m.path === path);
    for (const m of mine) await this.kv.del(snapshotKey(path, m.ts));
    this.index = this.index!.filter((m) => m.path !== path);
    this.lastTs.delete(path);
    return mine.length;
  }

  async clear(): Promise<void> {
    await this.kv.clear();
    this.index = [];
    this.lastTs.clear();
  }
}
