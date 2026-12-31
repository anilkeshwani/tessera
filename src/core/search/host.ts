import { isDiagramPath } from '../metadata/sourceFormat';
import { diagramSearchText } from './diagramText';
import { SearchCore, type CoreQueryOptions, type DocInput, type IndexSnapshot } from './core';
import { openSnapshotStore, type SnapshotStore } from './persist';
import type { StructureInput } from './structure';
import type { SearchResult, SearchSkipped } from './types';

export type SearchRequest =
  | { type: 'set'; items: DocInput[] }
  | { type: 'delete'; paths: string[] }
  | { type: 'rename'; from: string; to: string }
  | { type: 'renames'; pairs: [from: string, to: string][] }
  | { type: 'clear' }
  | { type: 'structure'; items: StructureInput[] }
  /** Starts reading the vault's persisted index, so it is ready by the time the listing arrives. */
  | { type: 'open'; vault: string }
  /** Takes what the persisted index has for the listed files; the reply's `paths` need no reading. */
  | { type: 'restore'; id: number }
  /** Every text has been sent; the index may now be persisted. */
  | { type: 'loaded' }
  /**
   * A `background` query waits its turn behind other background queries and behind every foreground
   * one, and neither cancels nor is canceled by them. It serves callers other than the search UI.
   */
  | { type: 'query'; id: number; query: string; options: Omit<CoreQueryOptions, 'onSkipped'>; background?: boolean };

/** Results stream in chunks, best first; `done` marks the last reply for an id. A superseded query gets an empty done reply. */
export interface SearchReply {
  id: number;
  results: SearchResult[];
  done: boolean;
  error?: string;
  skipped?: SearchSkipped[];
  /** A background query stopped because the index was reloaded under it; the engine runs it again. */
  canceled?: boolean;
  /** For a restore: the files whose text came from the persisted index. */
  paths?: string[];
  /** Sent (with id 0) once the index is loaded and no write of it is pending, so the page can reclaim memory. */
  persisted?: boolean;
}

/** Changed docs, as a share of all docs, after which the persisted index is written again; fewer are re-read at launch instead. */
const PERSIST_SHARE = 0.02;
const PERSIST_MIN = 20;
const PERSIST_DELAY_MS = 100;
/** Notes per persisted piece; a launch restores one piece at a time and searches between pieces. */
const CHUNK_DOCS = 6000;

/** Yields to the event loop so queued messages run first. A message channel avoids the 4 ms clamp of nested timeouts. */
function makeYield(): (fn: () => void) => void {
  if (typeof MessageChannel === 'undefined') return (fn) => void setTimeout(fn, 0);
  const ch = new MessageChannel();
  const queue: (() => void)[] = [];
  ch.port1.onmessage = () => queue.shift()?.();
  return (fn) => {
    queue.push(fn);
    ch.port2.postMessage(null);
  };
}

/**
 * Message handling shared by the worker and the in-thread fallback. A query runs in slices of a few
 * milliseconds; between slices the host takes newer messages, so a newer query cancels an older one
 * mid-run and index updates are not held up by a long query.
 */
export function createSearchHost(
  reply: (r: SearchReply) => void,
  core = new SearchCore(),
  openStore: (vault: string) => SnapshotStore | null = openSnapshotStore,
): (msg: SearchRequest) => void {
  type Run = { id: number; steps: Generator<SearchResult[] | null, void>; skipped: SearchSkipped[] };
  let running: Run | null = null;
  let next: Extract<SearchRequest, { type: 'query' }> | null = null;
  const background: Extract<SearchRequest, { type: 'query' }>[] = [];
  let backgroundRunning: Run | null = null;
  let scheduled = false;
  const defer = makeYield();
  let store: SnapshotStore | null = null;
  let reading: { it: AsyncGenerator<IndexSnapshot>; first: Promise<IteratorResult<IndexSnapshot>> } | null = null;
  // True from a restore request until its first piece is in: a query then waits instead of answering from an empty index.
  let awaitingFirstPiece = false;
  let loaded = false;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let saving = false;
  /** Set by a deletion: the next save runs whatever the number of changes. */
  let mustSave = false;

  /** Starts reading the persisted pieces; the first is fetched at once so it is ready when the listing arrives. */
  const read = () => {
    if (reading || !store) return reading;
    const s = store;
    const it = s.chunks ? s.chunks() : (async function* () {
      const whole = await s.load();
      if (whole) yield whole;
    })();
    reading = { it, first: it.next() };
    return reading;
  };
  const cancelRunning = () => {
    // Restoring renumbers the postings under a running query; the engine runs it again once loaded.
    if (backgroundRunning) reply({ id: backgroundRunning.id, results: [], done: true, canceled: true });
    backgroundRunning = null;
    if (!running) return;
    reply({ id: running.id, results: [], done: true });
    running = null;
  };
  const maybeSave = () => {
    if (!store || !loaded || saveTimer || saving || (!mustSave && core.changed < Math.max(PERSIST_MIN, core.size * PERSIST_SHARE))) return;
    saveTimer = setTimeout(save, PERSIST_DELAY_MS);
  };
  const reportIfSettled = () => {
    if (loaded && !saveTimer && !saving) reply({ id: 0, results: [], done: true, persisted: true });
  };
  const save = () => {
    saveTimer = undefined;
    // Snapshotting compacts the postings, which a running query still reads.
    if (running || next || backgroundRunning || background.length) return void (saveTimer = setTimeout(save, PERSIST_DELAY_MS));
    if (!store || !loaded) return;
    saving = true;
    mustSave = false;
    store
      .save(core.snapshotChunks(CHUNK_DOCS))
      .catch((err) => console.warn('search index could not be persisted', err))
      .finally(() => {
        saving = false;
        maybeSave();
        reportIfSettled();
      });
  };

  const step = () => {
    scheduled = false;
    if (awaitingFirstPiece) return;
    if (next) {
      if (running) reply({ id: running.id, results: [], done: true });
      const skipped: SearchSkipped[] = [];
      running = { id: next.id, steps: core.query(next.query, { ...next.options, onSkipped: (files) => skipped.push(...files) }), skipped };
      next = null;
    }
    if (!running && !backgroundRunning) {
      const b = background.shift();
      if (b) {
        const skipped: SearchSkipped[] = [];
        backgroundRunning = { id: b.id, steps: core.query(b.query, { ...b.options, onSkipped: (files) => skipped.push(...files) }), skipped };
      }
    }
    // A foreground query always runs first; the background one keeps its place and continues afterwards.
    const r = running ?? backgroundRunning;
    if (!r) return;
    const finish = () => {
      if (r === running) running = null;
      else backgroundRunning = null;
      if (background.length || backgroundRunning) schedule();
    };
    try {
      const it = r.steps.next();
      if (it.done) {
        finish();
        reply({ id: r.id, results: [], done: true, skipped: r.skipped });
        return;
      }
      if (it.value) reply({ id: r.id, results: it.value, done: false });
    } catch (err) {
      finish();
      reply({ id: r.id, results: [], done: true, error: String(err) });
      return;
    }
    schedule();
  };
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    defer(step);
  };

  return (msg) => {
    switch (msg.type) {
      case 'set':
        // Diagram XML becomes its labels here, in the worker: a large diagram takes tens of milliseconds.
        core.set(msg.items.map((it) => (it.text && isDiagramPath(it.path) ? { ...it, text: diagramSearchText(it.text) } : it)));
        maybeSave();
        break;
      case 'delete':
        core.delete(msg.paths);
        // A deleted note's text must not outlive it on disk (an encrypted note's plaintext, say).
        mustSave = true;
        maybeSave();
        break;
      case 'rename':
        core.rename(msg.from, msg.to);
        maybeSave();
        break;
      case 'renames':
        for (const [from, to] of msg.pairs) core.rename(from, to);
        maybeSave();
        break;
      case 'clear':
        core.clear();
        loaded = false;
        reading = null;
        break;
      case 'open':
        store = openStore(msg.vault);
        void read();
        break;
      case 'restore': {
        const r = read();
        reading = null;
        awaitingFirstPiece = !!r;
        void (async () => {
          const paths: string[] = [];
          if (r) {
            try {
              let res = await r.first;
              while (!res.done) {
                // The next piece is read while this one is restored, and queries run between pieces.
                const following = r.it.next();
                cancelRunning();
                for (const p of core.restore(res.value, false)) paths.push(p);
                if (awaitingFirstPiece) {
                  awaitingFirstPiece = false;
                  schedule();
                }
                res = await following;
              }
            } catch (err) {
              console.warn('persisted search index could not be read', err);
            }
            cancelRunning();
            core.finishRestore();
          }
          awaitingFirstPiece = false;
          schedule();
          reply({ id: msg.id, results: [], done: true, paths });
        })();
        break;
      }
      case 'loaded':
        loaded = true;
        maybeSave();
        reportIfSettled();
        break;
      case 'structure':
        core.setStructure(msg.items);
        break;
      case 'query':
        if (msg.background) {
          background.push(msg);
          schedule();
          break;
        }
        if (next) reply({ id: next.id, results: [], done: true });
        next = msg;
        schedule();
        break;
    }
  };
}
