import { Show } from 'solid-js';
import type { App, Feature } from '@/core/app';
import { dirname, isInside, MARKDOWN_EXTS, sanitizeFileName } from '@/core/path';
import type { VaultEntry } from '@/core/vault';
import { fuzzy } from '@/ui/primitives/fuzzy';
import { Kbd } from '@/ui/primitives/controls';
import { SuggestRow } from './suggestRows';

type Item =
  | { kind: 'file'; entry: VaultEntry; title: string; ranges?: [number, number][]; alias?: string; score: number }
  | { kind: 'create'; name: string }
  | { kind: 'unresolved'; name: string; ranges?: [number, number][]; score: number };

const MAX = 120;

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

  const titleOf = (e: VaultEntry) => (MARKDOWN_EXTS.has(e.ext) ? e.stem : e.name);

  const items = (query: string): Item[] => {
    lastQuery = query;
    const q = query.trim();
    if (!q) {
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
    const scored: Item[] = [];
    const lower = q.toLowerCase();
    let exact = false;
    for (const e of files) {
      const title = titleOf(e);
      let m = fuzzy(q, title);
      let score = m ? m.score + 100 : -Infinity;
      let ranges = m?.ranges;
      let alias: string | undefined;
      for (const a of aliases.get(e.path) ?? []) {
        const am = fuzzy(q, a);
        if (am && am.score + 90 > score) {
          score = am.score + 90;
          alias = a;
          ranges = undefined;
        }
      }
      if (score === -Infinity && q.includes('/')) {
        m = fuzzy(q, e.path);
        if (m) score = m.score;
      }
      if (score === -Infinity) continue;
      if (title.toLowerCase() === lower || e.path.toLowerCase() === lower || `${e.path.toLowerCase()}` === `${lower}.md`) exact = true;
      const r = recentRank.get(e.path);
      if (r !== undefined) score += 40 - Math.min(r, 30);
      if (!MARKDOWN_EXTS.has(e.ext)) score -= 15;
      if (isExcluded(e.path)) score -= 200;
      scored.push({ kind: 'file', entry: e, title, ranges: alias ? undefined : ranges, alias, score });
    }
    for (const name of unresolved) {
      const m = fuzzy(q, name);
      if (m) scored.push({ kind: 'unresolved', name, ranges: m.ranges, score: m.score + 50 });
    }
    scored.sort((a, b) => (b as { score: number }).score - (a as { score: number }).score);
    const out = scored.slice(0, MAX);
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
      app.commands.register({ id: 'switcher:open', name: 'Open quick switcher', icon: 'file-search', hotkeys: [{ modifiers: ['Mod'], key: 'o' }], run: () => openQuickSwitcher(app) }),
      app.workspace.registerRibbonAction({ id: 'switcher', title: 'Open quick switcher', icon: 'file-search', order: 10, onClick: () => openQuickSwitcher(app) }),
    ];
    return () => offs.forEach((o) => o());
  },
};
