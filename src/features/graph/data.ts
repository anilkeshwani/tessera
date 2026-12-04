import type { App } from '@/core/app';
import { folderNote } from '@/core/folderNotes';
import { substringMatcher, type GraphModel, type GraphSource } from './model';
import type { GroupColoring } from './controller';
import type { GraphGroup } from './settings';

export function sourceFromApp(app: App): GraphSource {
  const titles = app.titles?.get();
  const files = app.vault.files().map((f) => ({ path: f.path, ext: f.ext, ctime: f.stat.ctime }));
  const folderNotes = new Map<string, string>();
  for (const folder of app.vault.folders()) {
    const note = folderNote(app.vault, app.settings.store.files, folder.path);
    if (note) folderNotes.set(folder.path, note);
  }
  return {
    displayTitle: titles && ((path) => titles.displayTitle(path)),
    files,
    resolvedLinks: app.metadata.resolvedLinks,
    unresolvedLinks: app.metadata.unresolvedLinks,
    tagsOf: (p) => app.metadata.allTags(p),
    typedLinks: typedLinks(app, folderNotes),
    folderNotes,
  };
}

/** Source -> target node id -> type for every typed link. The first type seen for a pair wins. */
function typedLinks(app: App, folderNotes: ReadonlyMap<string, string>): Map<string, Map<string, string>> {
  const out = new Map<string, Map<string, string>>();
  const visit = (source: string) => {
    if (out.has(source)) return;
    const links = app.metadata.getCache(source)?.links;
    if (!links) return;
    let m: Map<string, string> | undefined;
    for (const l of links) {
      if (!l.type || !l.path) continue;
      const resolved = app.metadata.resolve(l.path, source) ?? `?${l.path.toLowerCase()}`;
      const target = folderNotes.get(resolved) ?? resolved;
      m ??= new Map();
      if (!m.has(target)) m.set(target, l.type);
    }
    if (m) out.set(source, m);
  };
  for (const source of app.metadata.resolvedLinks.keys()) visit(source);
  for (const source of app.metadata.unresolvedLinks.keys()) visit(source);
  return out;
}

/**
 * Runs graph filter and group queries through the search engine one at a time, because a newer
 * `search()` call cancels an older one. Results are cached per query until the index changes.
 */
export class QueryRunner {
  private cache = new Map<string, Promise<((path: string) => boolean) | null>>();
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private app: App) {}

  invalidate(): void {
    this.cache.clear();
  }

  matcher(query: string): Promise<((path: string) => boolean) | null> {
    const q = query.trim();
    if (!q) return Promise.resolve(null);
    let hit = this.cache.get(q);
    if (!hit) {
      hit = this.chain.then(() => this.run(q));
      this.chain = hit.catch(() => undefined);
      this.cache.set(q, hit);
    }
    return hit;
  }

  private async run(q: string): Promise<((path: string) => boolean) | null> {
    const search = this.app.search;
    try {
      if (!search || search.validate(q) !== null) return substringMatcher(q);
      let results = await search.search(q, { limit: 1_000_000, maxMatchesPerFile: 1 });
      // A concurrent search elsewhere may have superseded ours; one retry tells the two apart.
      if (results.length === 0) results = await search.search(q, { limit: 1_000_000, maxMatchesPerFile: 1 });
      const set = new Set(results.map((r) => r.path));
      return (p) => set.has(p);
    } catch {
      return substringMatcher(q);
    }
  }
}

/** Assigns each node to the first group whose query matches it. Tags and unresolved links match by label. */
export async function assignGroups(model: GraphModel, groups: GraphGroup[], runner: QueryRunner): Promise<GroupColoring | null> {
  const active = groups.filter((g) => g.query.trim());
  if (!active.length) return null;
  const matchers = await Promise.all(active.map((g) => runner.matcher(g.query)));
  const assign = new Int16Array(model.ids.length).fill(-1);
  for (let i = 0; i < model.ids.length; i++) {
    const id = model.ids[i];
    for (let g = 0; g < matchers.length; g++) {
      const m = matchers[g];
      if (m && m(id)) {
        assign[i] = g;
        break;
      }
    }
  }
  return { colors: active.map((g) => g.color), assign };
}
