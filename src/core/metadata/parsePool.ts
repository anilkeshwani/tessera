import type { IndexStats } from './index';
import type { ParseRequest, ParseResponse } from './indexer.worker';
import type { PackedCache } from './packed';

export interface ParsePool {
  parse(texts: string[]): Promise<PackedCache[]>;
  /** Ends the worker once its queue is empty; the next parse starts a new one. */
  release(): void;
  dispose(): void;
}

/** A worker idle this long after an incremental parse is ended, so its heap goes back to the OS. */
const WORKER_IDLE_MS = 60_000;

async function parseInThread(stats: IndexStats, texts: string[]): Promise<PackedCache[]> {
  stats.mainThreadParsed += texts.length;
  // The parser and its YAML library stay out of the startup bundle; workers parse normally.
  const [{ parseSource }, { pack }] = await Promise.all([import('./parseSource'), import('./packWrite')]);
  return texts.map((t) => pack(parseSource(t)));
}

function inThreadPool(stats: IndexStats): ParsePool {
  return {
    parse: (texts) => parseInThread(stats, texts),
    release() {},
    dispose() {},
  };
}

export function createParsePool(stats: IndexStats): ParsePool {
  if (typeof Worker === 'undefined') return inThreadPool(stats);
  const inThread = (texts: string[]) => parseInThread(stats, texts);
  let worker: Worker | null = null;
  let broken = false;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let releaseWhenIdle = false;
  let seq = 0;
  const pending = new Map<number, { texts: string[]; resolve: (c: PackedCache[]) => void }>();
  const stop = () => {
    clearTimeout(idleTimer);
    idleTimer = undefined;
    releaseWhenIdle = false;
    worker?.terminate();
    worker = null;
  };
  const fallBack = () => {
    // A broken worker must not stall indexing; finish everything on this thread instead.
    broken = true;
    stop();
    for (const [id, p] of pending) {
      pending.delete(id);
      void inThread(p.texts).then(p.resolve);
    }
  };
  const settle = () => {
    if (pending.size || !worker) return;
    if (releaseWhenIdle) stop();
    else {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(stop, WORKER_IDLE_MS);
    }
  };
  const start = (): Worker | null => {
    if (worker || broken) return worker;
    try {
      worker = new Worker(new URL('./indexer.worker.ts', import.meta.url), { type: 'module' });
    } catch {
      broken = true;
      return null;
    }
    stats.workersStarted = (stats.workersStarted ?? 0) + 1;
    worker.onmessage = (ev: MessageEvent<ParseResponse>) => {
      const p = pending.get(ev.data.id);
      if (!p) return;
      pending.delete(ev.data.id);
      if ('packed' in ev.data) {
        stats.workerParsed += ev.data.packed.length;
        p.resolve(ev.data.packed);
      } else if ('caches' in ev.data) {
        stats.workerParsed += ev.data.caches.length;
        const { caches } = ev.data;
        void import('./packWrite').then(({ pack }) => p.resolve(caches.map(pack)));
      } else void inThread(p.texts).then(p.resolve);
      settle();
    };
    worker.onerror = fallBack;
    return worker;
  };
  return {
    parse(texts) {
      const w = start();
      if (!w) return inThread(texts);
      clearTimeout(idleTimer);
      idleTimer = undefined;
      releaseWhenIdle = false;
      const id = ++seq;
      return new Promise((resolve) => {
        pending.set(id, { texts, resolve });
        w.postMessage({ id, texts } satisfies ParseRequest);
      });
    },
    release() {
      releaseWhenIdle = true;
      settle();
    },
    dispose: stop,
  };
}
