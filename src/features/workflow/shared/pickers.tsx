import type { App } from '@/core/app';
import { dirname, isInside, MARKDOWN_EXTS, sanitizeFileName } from '@/core/path';
import type { VaultEntry } from '@/core/vault';
import { SuggestRow } from '@/features/core/suggestRows';
import { fuzzy } from '@/ui/primitives/fuzzy';

type NoteItem = { kind: 'note'; entry: VaultEntry; ranges?: [number, number][] } | { kind: 'create'; name: string };

function matchNotes(app: App, query: string, exclude: Set<string>, limit = 100): NoteItem[] {
  const q = query.trim();
  const recent = new Map(app.workspace.recentFiles().map((p, i) => [p, i]));
  const files = app.vault.markdownFiles().filter((f) => !exclude.has(f.path));
  if (!q) {
    return files
      .sort((a, b) => (recent.get(a.path) ?? 1e9) - (recent.get(b.path) ?? 1e9) || b.stat.mtime - a.stat.mtime)
      .slice(0, limit)
      .map((entry) => ({ kind: 'note', entry }));
  }
  return files
    .map((entry) => ({ entry, m: fuzzy(q, entry.path.replace(/\.md$/i, '')) }))
    .filter((x) => x.m)
    .sort((a, b) => b.m!.score - a.m!.score)
    .slice(0, limit)
    .map((x) => ({ kind: 'note', entry: x.entry, ranges: x.m!.ranges }));
}

/** Fuzzy picker over the vault's notes. With `allowCreate`, typed text that matches no note offers a new one. */
export function pickNote(
  app: App,
  opts: { placeholder: string; exclude?: string[]; allowCreate?: boolean; onChoose: (choice: { path: string } | { create: string }) => void },
): void {
  const exclude = new Set(opts.exclude ?? []);
  app.ui.suggest<NoteItem>({
    placeholder: opts.placeholder,
    items: (query) => {
      const items = matchNotes(app, query, exclude);
      const name = sanitizeFileName(query);
      const exact = items.some((i) => i.kind === 'note' && i.entry.stem.toLowerCase() === name.toLowerCase());
      if (opts.allowCreate && name && !exact) items.push({ kind: 'create', name });
      return items;
    },
    render: (item) =>
      item.kind === 'create' ? (
        <SuggestRow icon="file-plus" title={`Create "${item.name}"`} muted />
      ) : (
        <SuggestRow icon="file-text" title={item.entry.stem} ranges={item.ranges?.map(([a, b]) => [a, b] as [number, number])} note={dirname(item.entry.path) || undefined} />
      ),
    onChoose: (item) => opts.onChoose(item.kind === 'create' ? { create: item.name } : { path: item.entry.path }),
    instructions: [{ key: '↵', label: 'choose' }, { key: 'esc', label: 'cancel' }],
    emptyText: 'No matching notes',
  });
}

/** Markdown files inside a folder, recursively, sorted by path. */
export function filesInFolder(app: App, folder: string): VaultEntry[] {
  const f = folder.replace(/^\/+|\/+$/g, '');
  return app.vault
    .files()
    .filter((e) => MARKDOWN_EXTS.has(e.ext) && (f ? isInside(e.path, f) && e.path !== f : true))
    .sort((a, b) => a.path.localeCompare(b.path));
}
