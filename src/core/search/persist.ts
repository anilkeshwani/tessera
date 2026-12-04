import { createStore, del, get, setMany, type UseStore } from 'idb-keyval';
import { SNAPSHOT_VERSION, type IndexSnapshot } from './core';

export interface SnapshotStore {
  /** The whole stored index as one snapshot. */
  load(): Promise<IndexSnapshot | undefined>;
  /**
   * The stored index piece by piece, in the order it was saved; each piece is read only when the
   * previous one has been taken, so a caller can do work (answer queries) in between.
   */
  chunks?(): AsyncGenerator<IndexSnapshot>;
  /** Replaces the stored index; an array is stored as separate pieces. */
  save(snap: IndexSnapshot | IndexSnapshot[]): Promise<void>;
}

interface Meta {
  version: number;
  count: number;
}

const META = 'meta';
const chunkKey = (i: number) => `chunk:${i}`;

/** Concatenates pieces saved by `snapshotChunks` back into one snapshot with global ids. */
export function joinChunks(chunks: IndexSnapshot[]): IndexSnapshot | undefined {
  if (!chunks.length) return undefined;
  if (chunks.length === 1) return chunks[0];
  const posts = new Map<string, number[]>();
  let base = 0;
  for (const c of chunks) {
    let from = 0;
    c.toks.forEach((tok, k) => {
      let list = posts.get(tok);
      if (!list) posts.set(tok, (list = []));
      for (let i = from; i < c.ends[k]; i++) list.push((((c.post[i] >>> 8) + base) << 8) | (c.post[i] & 255));
      from = c.ends[k];
    });
    base += c.paths.length;
  }
  const toks = [...posts.keys()];
  const ends = new Int32Array(toks.length);
  const post = new Int32Array([...posts.values()].reduce((n, l) => n + l.length, 0));
  let k = 0;
  toks.forEach((tok, i) => {
    for (const v of posts.get(tok)!) post[k++] = v;
    ends[i] = k;
  });
  const cat = <T>(f: (c: IndexSnapshot) => ArrayLike<T>): T[] => chunks.flatMap((c) => Array.from(f(c)));
  return {
    version: chunks[0].version, paths: cat((c) => c.paths), mtimes: Float64Array.from(cat((c) => c.mtimes)), sizes: Float64Array.from(cat((c) => c.sizes)),
    texts: cat((c) => c.texts), patches: cat((c) => c.patches), fmEnds: Int32Array.from(cat((c) => c.fmEnds)), aliases: cat((c) => c.aliases), toks, ends, post,
  };
}

/**
 * The persisted search index of one vault, in IndexedDB, or null where IndexedDB is missing. It is kept as
 * a few large records (one per chunk of notes) under a meta record, so a launch can restore and search the
 * first chunk before the rest has been read.
 */
export function openSnapshotStore(vaultName: string): SnapshotStore | null {
  if (typeof indexedDB === 'undefined') return null;
  let store: UseStore;
  try {
    store = createStore(`tessera-search:${vaultName}`, 'index');
  } catch {
    return null;
  }
  async function* chunks(): AsyncGenerator<IndexSnapshot> {
    const meta = await get<Meta>(META, store);
    if (!meta || meta.version !== SNAPSHOT_VERSION) return;
    for (let i = 0; i < meta.count; i++) {
      const c = await get<IndexSnapshot>(chunkKey(i), store);
      if (!c) return;
      yield c;
    }
  }
  return {
    async load() {
      const all: IndexSnapshot[] = [];
      for await (const c of chunks()) all.push(c);
      return joinChunks(all);
    },
    chunks,
    async save(snap) {
      const list = Array.isArray(snap) ? snap : [snap];
      const old = await get<Meta>(META, store);
      await setMany([...list.map((c, i): [string, unknown] => [chunkKey(i), c]), [META, { version: SNAPSHOT_VERSION, count: list.length } satisfies Meta]], store);
      for (let i = list.length; i < (old?.count ?? 0); i++) await del(chunkKey(i), store);
      // The single record written by earlier builds.
      if (!old) await del('snapshot', store);
    },
  };
}
