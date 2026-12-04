import { Show } from 'solid-js';
import type { App, Feature } from '@/core/app';
import { dirname, isInside, MARKDOWN_EXTS, sanitizeFileName } from '@/core/path';
import type { VaultEntry } from '@/core/vault';
import { fuzzyMatchPrepared, prepareFuzzy, prepareFuzzyQuery, type PreparedFuzzy } from '@/core/search/fuzzy';
import { Kbd } from '@/ui/primitives/controls';
import { SuggestRow } from './suggestRows';

type Item =
  | { kind: 'file'; entry: VaultEntry; title: string; ranges?: [number, number][]; alias?: string; score: number }
  | { kind: 'create'; name: string }
  | { kind: 'unresolved'; name: string; ranges?: [number, number][]; score: number };

const MAX = 120;
/** A match that starts at the first character of the name ("lor" in "Lorem"). */
const BONUS_PREFIX = 25;
const BONUS_EXACT = 60;

function safe<T>(fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

export function openQuickSwitcher(app: App): void {
  const vault = app.vault;
  const excluded = app.settings.store.files.excluded.filter(Boolean);
  const isExcluded = (p: string) => excluded.some((x) => isInside(p, x.replace(/\/$/, '')));
  // Snapshot once per open; typing only scores this list.
  const files = vault.files();
  const recent = app.workspace.recentFiles();
  const recentRank = new Map(recent.map((p, i) => [p, i]));
  const aliases = new Map<string, string[]>();
  for (const f of files) {
    if (!MARKDOWN_EXTS.has(f.ext)) continue;
    const a = safe(() => app.metadata.aliases(f.path), []);
    if (a.length) aliases.set(f.path, a);
  }
  const unresolved = new Set<string>();
  safe(() => {
    for (const m of app.metadata.unresolvedLinks.values()) for (const name of m.keys()) unresolved.add(name);
  }, undefined);
  let lastQuery = '';
  // Prepared (folded) names are built once per open; each keystroke only scores them.
  const prepared = new Map<string, PreparedFuzzy>();
  const prep = (s: string) => {
    let p = prepared.get(s);
    if (!p) prepared.set(s, (p = prepareFuzzy(s)));
    return p;
  };
  // Prepare names in small slices while the user starts typing, so the first keystroke only scores.
  let warmAt = 0;
  const warm = () => {
    const t = performance.now();
    while (warmAt < files.length && performance.now() - t < 4) {
      const e = files[warmAt++];
      prep(titleOf(e));
      for (const a of aliases.get(e.path) ?? []) prep(a);
    }
    if (warmAt < files.length) setTimeout(warm, 0);
  };
  setTimeout(warm, 0);
  // Files that matched the previous query. Typing more characters can only remove matches, so the
  // next keystroke scores this list, which keeps typing fast on very large vaults.
  let narrowFrom: { query: string; files: VaultEntry[]; names: string[] } | null = null;

  const titleOf = (e: VaultEntry) => (MARKDOWN_EXTS.has(e.ext) ? e.stem : e.name);

  const items = (query: string): Item[] => {
    lastQuery = query;
    const q = query.trim();
    if (!q) {
      narrowFrom = null;
      const out: Item[] = [];
      const seen = new Set<string>();
      for (const p of recent) {
        const e = vault.get(p);
        if (e && !e.isFolder) {
          out.push({ kind: 'file', entry: e, title: titleOf(e), score: 0 });
          seen.add(p);
        }
      }
      const rest = files.filter((f) => MARKDOWN_EXTS.has(f.ext) && !seen.has(f.path)).sort((a, b) => b.stat.mtime - a.stat.mtime);
      for (const e of rest.slice(0, MAX - out.length)) out.push({ kind: 'file', entry: e, title: titleOf(e), score: 0 });
      return out;
    }
    const scored: (Item & { score: number })[] = [];
    const pq = prepareFuzzyQuery(q);
    const lower = q.toLowerCase();
    const narrow = narrowFrom && q.startsWith(narrowFrom.query) ? narrowFrom : null;
    const pool = narrow ? narrow.files : files;
    const kept: VaultEntry[] = [];
    let exact = false;
    // Basename first, then aliases, then the folder path only when the query has a slash.
    const scoreOf = (text: string, base: number): { score: number; ranges: [number, number][] } | null => {
      const m = fuzzyMatchPrepared(pq, prep(text));
      if (!m) return null;
      let score = m.score + base;
      if (m.ranges[0]?.[0] === 0) score += BONUS_PREFIX;
      if (prep(text).lower === pq.lower) score += BONUS_EXACT;
      return { score, ranges: m.ranges };
    };
    for (const e of pool) {
      const title = titleOf(e);
      const m = scoreOf(title, 100);
      let score = m ? m.score : -Infinity;
      let ranges = m?.ranges;
      let alias: string | undefined;
      for (const a of aliases.get(e.path) ?? []) {
        const am = scoreOf(a, 90);
        if (am && am.score > score) {
          score = am.score;
          alias = a;
          ranges = am.ranges;
        }
      }
      if (score === -Infinity && q.includes('/')) {
        const pm = scoreOf(e.path, 0);
        if (pm) score = pm.score;
      }
      if (score === -Infinity) continue;
      kept.push(e);
      if (title.toLowerCase() === lower || e.path.toLowerCase() === lower || `${e.path.toLowerCase()}` === `${lower}.md`) exact = true;
      const r = recentRank.get(e.path);
      if (r !== undefined) score += 40 - Math.min(r, 30);
      if (!MARKDOWN_EXTS.has(e.ext)) score -= 15;
      if (isExcluded(e.path)) score -= 200;
      scored.push({ kind: 'file', entry: e, title, ranges, alias, score });
    }
    const names: string[] = [];
    for (const name of narrow ? narrow.names : unresolved) {
      const m = scoreOf(name, 50);
      if (!m) continue;
      names.push(name);
      scored.push({ kind: 'unresolved', name, ranges: m.ranges, score: m.score });
    }
    narrowFrom = { query: q, files: kept, names };
    // Ties keep a fixed order (recent first, then shorter and alphabetical names) so rows do not jump while typing.
    const key = (it: Item) => (it.kind === 'file' ? it.entry.path : it.kind === 'unresolved' ? it.name : '');
    const rank = (it: Item) => (it.kind === 'file' ? (recentRank.get(it.entry.path) ?? 1e9) : 1e9);
    scored.sort((a, b) => b.score - a.score || rank(a) - rank(b) || key(a).length - key(b).length || key(a).localeCompare(key(b)));
    const out: Item[] = scored.slice(0, MAX);
    if (!exact && sanitizeFileName(q.split('/').pop()!)) {
      if (out.length) out.push({ kind: 'create', name: q });
      else out.unshift({ kind: 'create', name: q });
    }
    return out;
  };

  const create = async (name: string, newTab: boolean) => {
    const parts = name.split('/');
    const stemName = parts.pop()!.replace(/\.md$/i, '');
    const folder = parts.length ? parts.join('/') : undefined;
    try {
      const existing = vault.findCaseInsensitive(`${folder ? `${folder}/` : ''}${stemName}.md`);
      const entry = existing ?? (await app.files.createNote({ name: stemName, folder, sourcePath: app.workspace.activeFile() }));
      await app.workspace.openFile(entry.path, { target: newTab ? 'tab' : 'current' });
    } catch (err) {
      app.ui.notice(`Could not create "${name}": ${(err as Error).message}`, { kind: 'error' });
    }
  };

  app.ui.suggest<Item>({
    placeholder: 'Find or create a note...',
    items,
    render: (it) => {
      if (it.kind === 'create') return <SuggestRow icon="file-plus" title={`Create "${it.name}"`} aside={<Kbd>⇧↵</Kbd>} />;
      if (it.kind === 'unresolved') return <SuggestRow icon="file-question" title={it.name} ranges={it.ranges} note="Not created yet" muted />;
      const folder = dirname(it.entry.path);
      return (
        <SuggestRow
          icon={MARKDOWN_EXTS.has(it.entry.ext) ? 'file-text' : 'file'}
          title={it.alias ?? it.title}
          ranges={it.ranges}
          note={
            <Show when={it.alias || folder} fallback={undefined}>
              {it.alias ? `${it.title}${folder ? ` in ${folder}` : ''}` : folder}
            </Show>
          }
          aside={!MARKDOWN_EXTS.has(it.entry.ext) ? <span class="sg-badge">{it.entry.ext}</span> : undefined}
        />
      );
    },
    onChoose: (it, ev) => {
      if (ev.shift && lastQuery.trim()) return void create(lastQuery.trim(), ev.mod);
      if (it.kind === 'create' || it.kind === 'unresolved') return void create(it.name, ev.mod);
      void app.workspace.openFile(it.entry.path, { target: ev.mod && ev.alt ? 'split-right' : ev.mod ? 'tab' : 'current' });
    },
    instructions: [
      { key: '↑↓', label: 'navigate' },
      { key: '↵', label: 'open' },
      { key: app.platform.isApple ? '⌘↵' : 'Ctrl+↵', label: 'new tab' },
      { key: '⇧↵', label: 'create' },
      { key: 'esc', label: 'dismiss' },
    ],
    emptyText: 'No notes found',
  });
}

export const quickSwitcherFeature: Feature = {
  id: 'switcher',
  name: 'Quick switcher',
  description: 'Jump to any note by name or alias, or create one.',
  core: true,
  setup(app) {
    const offs = [
      app.commands.register({ id: 'switcher:open', name: 'Open quick switcher', icon: 'file-search', run: () => openQuickSwitcher(app) }),
      app.workspace.registerRibbonAction({ id: 'switcher', title: 'Open quick switcher', icon: 'file-search', order: 10, onClick: () => openQuickSwitcher(app) }),
    ];
    return () => offs.forEach((o) => o());
  },
};
