import { createSignal } from 'solid-js';
import type { App } from '@/core/app';
import { MARKDOWN_EXTS } from '@/core/path';
import { EDITED_CANDIDATES, insertEdited, type EditedNote } from './data';

export function homeActivity(app: App) {
  const { metadata, vault } = app;
  const [snapshot, setSnapshot] = createSignal<{ notes: number; tags: number; edited: EditedNote[] } | null>();
  const pending = new Map<string, boolean>();
  const subscriptions: (() => void)[] = [];
  let task: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let scanning = false;
  let reload = false;
  let notes = 0;
  let edited: EditedNote[] = [];
  const publish = () => setSnapshot({ ...(metadata.noteCounts?.() ?? { notes, tags: 0 }), edited });

  function queueFlush() {
    if (!scanning && task === undefined) task = setTimeout(flush, 80);
  }

  function flush() {
    task = undefined;
    if (reload) {
      reload = false;
      scan();
      return;
    }
    const cutoff = edited[EDITED_CANDIDATES - 1];
    const next = edited.filter(({ path }) => !pending.has(path));
    for (const [path, present] of pending) {
      const entry = present ? vault.get(path) : undefined;
      if (entry && !entry.isFolder && MARKDOWN_EXTS.has(entry.ext)) insertEdited(next, path, entry.stat.mtime);
    }
    // A rename emits both a deletion and an insertion. Refill only if the batch lowers the cutoff.
    const last = next[EDITED_CANDIDATES - 1];
    reload = !!cutoff && (!last || last.mtime < cutoff.mtime);
    pending.clear();
    edited = next;
    publish();
    if (reload) queueFlush();
  }

  function scan() {
    scanning = true;
    pending.clear();
    const indexed = metadata.indexedNotes?.();
    const entries = indexed ? undefined : vault.all();
    const top: EditedNote[] = [];
    let count = 0;
    const step = () => {
      task = undefined;
      const start = performance.now();
      let i = 0;
      for (;;) {
        const result = indexed ? indexed.next() : entries!.next();
        if (result.done) break;
        const entry = typeof result.value === 'string' ? vault.get(result.value) : result.value;
        if (entry && !entry.isFolder && MARKDOWN_EXTS.has(entry.ext)) {
          count++;
          insertEdited(top, entry.path, entry.stat.mtime);
        }
        if (++i % 128 === 0 && performance.now() - start >= 3) {
          task = setTimeout(step, 0);
          return;
        }
      }
      notes = count;
      edited = top;
      scanning = false;
      if (pending.size || reload) flush();
      else publish();
    };
    step();
  }

  const fail = () => { if (!stopped) setSnapshot(null); };
  if (metadata.initialIndexFailed) fail();
  else {
    subscriptions.push(metadata.on('failed', fail));
    void metadata.ready.then(() => {
      if (stopped) return;
      const change = (path: string, exists: boolean) => {
        if (!reload) pending.set(path, exists);
        if (pending.size >= 128) {
          pending.clear();
          reload = true;
        }
        queueFlush();
      };
      if (metadata.indexedNotes) {
        let reindexing = false;
        subscriptions.push(
          metadata.on('changed', (path) => change(path, true)),
          metadata.on('deleted', (path) => change(path, false)),
          vault.on('loaded', () => { reindexing = true; }),
          metadata.on('resolved', () => {
            if (!reindexing) return;
            reindexing = false;
            reload = true;
            queueFlush();
          }),
        );
      } else {
        const recheck = () => { reload = true; queueFlush(); };
        subscriptions.push(
          vault.on('create', recheck), vault.on('modify', recheck), vault.on('rename', recheck),
          vault.on('delete', recheck), vault.on('loaded', recheck),
        );
      }
      // Let the index-ready handlers finish before Home takes its first slice.
      scanning = true;
      task = setTimeout(scan, 0);
    }, fail);
  }

  return {
    snapshot,
    dispose() {
      stopped = true;
      clearTimeout(task);
      subscriptions.forEach((off) => off());
    },
  };
}
