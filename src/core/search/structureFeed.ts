import { packedCache } from '../metadata';
import type { FileCache, MetadataCache } from '../metadata/types';
import { isMarkdown } from '../path';
import type { Vault } from '../vault';
import { yieldTask } from '../yieldTask';
import type { StructureInput } from './structure';

const CHUNK = 500;
const SLICE_MS = 8;

/**
 * Sends the search worker each note's structure from the metadata cache, so structured queries do not
 * parse every note a second time. Caches restored from disk emit no events, so every note goes once the
 * initial index is ready; after that, each re-parsed note follows its `changed` event.
 */
export function feedStructure(vault: Vault, metadata: MetadataCache, send: (items: StructureInput[]) => void): () => void {
  let disposed = false;
  let ready = false;
  const queued = new Map<string, StructureInput>();
  let scheduled = false;
  const flush = () => {
    scheduled = false;
    if (disposed || !queued.size) return;
    send([...queued.values()]);
    queued.clear();
  };
  // The packing code loads with the initial feed, which waits for the index anyway; that keeps it out of
  // the startup bundle. Changes before then are covered by the initial feed.
  let structure: typeof import('./structure') | undefined;
  const input = (path: string, mtime: number, cache: FileCache): StructureInput => ({
    path, mtime, structure: structure!.toStructure(cache),
  });
  const off = metadata.on('changed', (path, cache) => {
    if (!ready || disposed) return;
    queued.set(path, input(path, vault.get(path)?.stat.mtime ?? 0, cache));
    if (!scheduled) {
      scheduled = true;
      void yieldTask().then(flush);
    }
  });
  void metadata.ready.then(async () => {
    structure = await import('./structure');
    if (disposed) return;
    ready = true;
    let batch: StructureInput[] = [];
    let slice = performance.now();
    for (const f of vault.files()) {
      if (disposed) return;
      if (!isMarkdown(f.path)) continue;
      // The packed form avoids decoding every note's cache just to re-pack it.
      const p = packedCache(metadata, f.path);
      if (p) batch.push({ path: f.path, mtime: f.stat.mtime, structure: structure.packedToStructure(p) });
      else {
        const c = metadata.getCache(f.path);
        if (c) batch.push(input(f.path, f.stat.mtime, c));
      }
      if (batch.length < CHUNK) continue;
      send(batch);
      batch = [];
      if (performance.now() - slice > SLICE_MS) {
        await yieldTask();
        slice = performance.now();
      }
    }
    if (batch.length && !disposed) send(batch);
  });
  return () => {
    disposed = true;
    off();
  };
}
