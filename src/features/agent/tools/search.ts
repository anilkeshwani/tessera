import type { App } from '@/core/app';
import type { SearchResult } from '@/core/search/types';
import type { VaultTool } from '../types';
import { capped, defineTool, limitProp, objectSchema, readLimit, reqString, stringProp, ToolError } from './shared';

const LINES_PER_FILE = 3;
/** Ask for more files than are shown, so excluded ones do not use up the limit and the rest can be counted. */
const FETCH_FILES = 500;
const RETRY_DELAY_MS = 300;

/**
 * The engine's background channel keeps the agent's searches from superseding the search pane's.
 * An engine without one shares the pane's channel, where a newer call resolves an older one to [],
 * so calls queue and a superseded one retries once.
 */
async function runQuery(app: App, query: string): Promise<SearchResult[]> {
  if (app.search.searchBackground) return app.search.searchBackground(query, { limit: FETCH_FILES, maxMatchesPerFile: LINES_PER_FILE });
  // `stats` exists only on the real engine; it is the only sign that another caller started a query.
  const stats = (app.search as { stats?: { queries: number } }).stats;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
    const pending = app.search.search(query, { limit: FETCH_FILES, maxMatchesPerFile: LINES_PER_FILE });
    const mine = stats?.queries;
    const results = await pending;
    if (results.length || stats?.queries === mine) return results;
  }
  throw new ToolError('The search was interrupted by another search. Try again.');
}

export function searchNotesTool(): VaultTool {
  let queue: Promise<unknown> = Promise.resolve();
  return defineTool({
    name: 'search_notes',
    kind: 'read',
    description:
      'Full-text search of the vault from its index, ranked, with matching lines. Prefer it to grep. ' +
      'Query language: words are ANDed, "exact phrase", a OR b, -excluded, path:folder, file:name, tag:#tag, [property:value], /regex/.',
    inputSchema: objectSchema({ query: stringProp('The search query.'), limit: limitProp }, ['query']),
    async run(app, input, ctx) {
      const query = reqString(input, 'query');
      const limit = readLimit(input);
      const invalid = app.search.validate(query);
      if (invalid) throw new ToolError(`Invalid query: ${invalid}`);
      const job = queue.then(() => runQuery(app, query));
      queue = job.catch(() => {});
      const results = await job;
      const visible = results.filter((r) => !ctx.isExcluded(r.path));
      if (!visible.length) return 'No matches.';
      const blocks = visible.map((r, i) => {
        const matches = r.matches.slice(0, LINES_PER_FILE);
        if (i < limit) for (const m of matches) ctx.recordRead(r.path, { from: m.line + 1, to: m.line + 1 });
        return [r.path, ...matches.map((m) => `  L${m.line + 1}: ${m.text}`)].join('\n');
      });
      return capped(blocks, limit, 'files', results.length >= FETCH_FILES);
    },
  });
}
