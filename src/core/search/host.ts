import { SearchCore, type CoreQueryOptions, type DocInput } from './core';
import type { SearchResult } from './types';

export type SearchRequest =
  | { type: 'set'; items: DocInput[] }
  | { type: 'delete'; paths: string[] }
  | { type: 'rename'; from: string; to: string }
  | { type: 'clear' }
  | { type: 'query'; id: number; query: string; options: CoreQueryOptions };

/** Results stream in chunks, best first; `done` marks the last reply for an id. A superseded query gets an empty done reply. */
export interface SearchReply {
  id: number;
  results: SearchResult[];
  done: boolean;
  error?: string;
}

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
export function createSearchHost(reply: (r: SearchReply) => void, core = new SearchCore()): (msg: SearchRequest) => void {
  let running: { id: number; steps: Generator<SearchResult[] | null, void> } | null = null;
  let next: Extract<SearchRequest, { type: 'query' }> | null = null;
  let scheduled = false;
  const defer = makeYield();

  const step = () => {
    scheduled = false;
    if (next) {
      if (running) reply({ id: running.id, results: [], done: true });
      running = { id: next.id, steps: core.query(next.query, next.options) };
      next = null;
    }
    const r = running;
    if (!r) return;
    try {
      const it = r.steps.next();
      if (it.done) {
        running = null;
        reply({ id: r.id, results: [], done: true });
        return;
      }
      if (it.value) reply({ id: r.id, results: it.value, done: false });
    } catch (err) {
      running = null;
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
        core.set(msg.items);
        break;
      case 'delete':
        core.delete(msg.paths);
        break;
      case 'rename':
        core.rename(msg.from, msg.to);
        break;
      case 'clear':
        core.clear();
        break;
      case 'query':
        if (next) reply({ id: next.id, results: [], done: true });
        next = msg;
        schedule();
        break;
    }
  };
}
