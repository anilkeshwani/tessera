import { SearchCore, type CoreQueryOptions, type DocInput } from './core';
import type { SearchResult } from './types';

export type SearchRequest =
  | { type: 'set'; items: DocInput[] }
  | { type: 'delete'; paths: string[] }
  | { type: 'rename'; from: string; to: string }
  | { type: 'clear' }
  | { type: 'query'; id: number; query: string; options: CoreQueryOptions };

export interface SearchReply {
  id: number;
  results: SearchResult[];
  error?: string;
}

/**
 * Message handling shared by the worker and the in-thread fallback. Queries run on a zero timeout,
 * so a newer query that arrives first replaces an older one that has not started.
 */
export function createSearchHost(reply: (r: SearchReply) => void): (msg: SearchRequest) => void {
  const core = new SearchCore();
  let pending: Extract<SearchRequest, { type: 'query' }> | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const run = () => {
    timer = undefined;
    const q = pending;
    pending = null;
    if (!q) return;
    try {
      reply({ id: q.id, results: core.run(q.query, q.options) });
    } catch (err) {
      reply({ id: q.id, results: [], error: String(err) });
    }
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
        if (pending) reply({ id: pending.id, results: [] });
        pending = msg;
        timer ??= setTimeout(run, 0);
        break;
    }
  };
}
