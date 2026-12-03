import type { App } from '@/core/app';
import { basename, stem } from '@/core/path';
import type { SearchResult } from '@/core/search/types';

const LIMIT = 50;
// The search engine drops a call that a newer one supersedes, so queries of one app run one at a time.
const queues = new WeakMap<App, Promise<unknown>>();

function runQuery(app: App, query: string): Promise<SearchResult[]> {
  const prev = queues.get(app) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(() => app.search.search(query, { limit: LIMIT }));
  queues.set(app, next);
  return next;
}

/** Renders the results of a ```query block: a count header and file links with match snippets. */
export async function renderQuery(app: App, source: string, el: HTMLElement, opts: { static?: boolean } = {}): Promise<void> {
  const doc = el.ownerDocument;
  el.classList.add('md-query');
  const header = doc.createElement('div');
  header.className = 'md-query-header';
  el.replaceChildren(header);
  const query = source.trim();
  if (!query) {
    header.textContent = 'Empty query';
    return;
  }
  const invalid = app.search.validate(query);
  if (invalid) {
    header.textContent = `Invalid query: ${invalid}`;
    el.classList.add('is-error');
    return;
  }
  header.textContent = 'Searching';
  let results: SearchResult[];
  try {
    results = await runQuery(app, query);
  } catch (err) {
    header.textContent = `Search failed: ${err instanceof Error ? err.message : String(err)}`;
    el.classList.add('is-error');
    return;
  }
  header.textContent = results.length === 1 ? '1 result' : `${results.length >= LIMIT ? `${LIMIT}+` : results.length} results`;
  const list = doc.createElement('div');
  list.className = 'md-query-results';
  for (const r of results) {
    const item = doc.createElement('div');
    item.className = 'md-query-result';
    const title = doc.createElement('a');
    title.className = 'internal-link md-query-title';
    title.dataset.href = r.path;
    title.setAttribute('href', r.path);
    title.textContent = stem(r.path);
    const path = doc.createElement('span');
    path.className = 'md-query-path';
    path.textContent = r.path === basename(r.path) ? '' : r.path;
    item.append(title, path);
    if (r.matches.length) {
      const ul = doc.createElement('ul');
      ul.className = 'md-query-matches';
      for (const m of r.matches.slice(0, 5)) {
        const li = doc.createElement('li');
        li.className = 'md-query-match';
        li.dataset.path = r.path;
        li.dataset.offset = String(m.offset);
        li.dataset.length = String(m.end - m.start);
        const mark = doc.createElement('mark');
        mark.textContent = m.text.slice(m.start, m.end);
        li.append(m.text.slice(0, m.start), mark, m.text.slice(m.end));
        ul.append(li);
      }
      item.append(ul);
    }
    list.append(item);
  }
  el.append(list);
  if (opts.static) return;
  list.addEventListener('click', (e) => {
    const li = (e.target as Element).closest?.<HTMLElement>('.md-query-match');
    if (!li) return;
    e.stopPropagation();
    const from = Number(li.dataset.offset);
    const to = from + Number(li.dataset.length);
    void app.workspace.openFile(li.dataset.path!, { state: { select: { from, to } } }).catch((err) => console.error(err));
  });
}
