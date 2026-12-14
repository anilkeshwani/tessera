import { Show } from 'solid-js';
import type { App } from '@/core/app';
import { dirname, isInside, MARKDOWN_EXTS, sanitizeFileName } from '@/core/path';
import type { VaultEntry } from '@/core/vault';
import { fuzzyMatchPrepared, prepareFuzzy, prepareFuzzyQuery, type PreparedFuzzy } from '@/core/search/fuzzy';
import { foldBase, lowerFold } from '@/core/search/fold';
import { Kbd } from '@/ui/primitives/controls';
import { SuggestRow } from '../suggestRows';
import type { PaletteProvider } from './types';
import { candidateScore, NOTE_SCORE_LIMIT, shortlist, type CandidateText } from './noteCandidates';

export type NoteItem =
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

/** The quick switcher's note search: names, aliases, unresolved links and "create", scored over a snapshot taken when the provider is built. */
export function createNotesProvider(app: App): PaletteProvider<NoteItem> {
  const vault = app.vault;
  const excluded = app.settings.store.files.excluded.filter(Boolean);
  const isExcluded = (p: string) => excluded.some((x) => isInside(p, x.replace(/\/$/, '')));
  // Snapshot once per open; queries reuse its folded names and previous survivors.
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
  let matched = 0;
  // Shared names and aliases need only one folded representation.
  const prepared = new Map<string, PreparedFuzzy>();
  const prep = (s: string) => {
    let p = prepared.get(s);
    if (!p) prepared.set(s, (p = prepareFuzzy(s)));
    return p;
  };
  const fileName = (e: VaultEntry) => (MARKDOWN_EXTS.has(e.ext) ? e.stem : e.name);
  // Display titles belong to the snapshot; a title that changes while the switcher is open rebuilds it.
  let titles = app.titles?.get();
  let titleVersion = titles?.version() ?? -1;
  const titleOf = (e: VaultEntry) => titles?.peek(e.path)?.text ?? fileName(e);
  const build = () => files.map((e) => {
    const r = recentRank.get(e.path);
    const title = titleOf(e);
    const name = fileName(e);
    // A note with a display title still matches by file name; its row shows the title without match ranges.
    const nameText = title === name ? undefined : prep(name);
    return {
      entry: e, title, exactTitle: title.toLowerCase(), exactName: name.toLowerCase(), exactPath: e.path.toLowerCase(), rank: r ?? 1e9, nameText,
      fields: [
        { text: prep(title), base: 100, alias: undefined as string | undefined },
        ...(nameText ? [{ text: nameText, base: 100, alias: undefined as string | undefined }] : []),
        ...(aliases.get(e.path) ?? []).map((a) => ({ text: prep(a), base: 90, alias: a })),
      ],
      path: { original: e.path, lower: lowerFold(foldBase(e.path).text) },
      boost: (r === undefined ? 0 : 40 - Math.min(r, 30)) - (MARKDOWN_EXTS.has(e.ext) ? 0 : 15) - (isExcluded(e.path) ? 200 : 0),
    };
  });
  let candidates = build();
  type FileCandidate = typeof candidates[number];
  for (const name of unresolved) prep(name);
  let narrowFrom: { query: string; paths: boolean; files: FileCandidate[]; names: string[] } | null = null;
  let emptyItems: NoteItem[] | undefined;

  const items = (query: string): NoteItem[] => {
    const current = app.titles?.get();
    const version = current?.version() ?? -1;
    if (current !== titles || version !== titleVersion) {
      titles = current;
      titleVersion = version;
      candidates = build();
      narrowFrom = null;
      emptyItems = undefined;
    }
    lastQuery = query;
    const q = query.trim();
    if (!q) {
      narrowFrom = null;
      if (emptyItems) return emptyItems;
      const out: NoteItem[] = [];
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
      return (emptyItems = out);
    }
    const scored: (NoteItem & { score: number })[] = [];
    const pq = prepareFuzzyQuery(q);
    const lower = q.toLowerCase();
    const matchPaths = q.includes('/');
    const narrow = narrowFrom && pq.lower.startsWith(narrowFrom.query) && matchPaths === narrowFrom.paths ? narrowFrom : null;
    const kept: FileCandidate[] = [];
    const names: string[] = [];
    let exact = false;
    type Candidate = { file?: FileCandidate; text: CandidateText; base: number; alias?: string; estimate: number; key: string; rank: number };
    // Notes on disk fill the shortlist before unresolved links, as they do the list.
    const best = shortlist<Candidate>(NOTE_SCORE_LIMIT, (a, b) => (a.file ? 0 : 1) - (b.file ? 0 : 1) || b.estimate - a.estimate || a.rank - b.rank || a.key.length - b.key.length || a.key.localeCompare(b.key));
    const offer = (file: FileCandidate, text: CandidateText, base: number, alias?: string) => {
      const score = candidateScore(pq.lower, text);
      if (score === null) return false;
      const estimate = score + base + file.boost;
      const worst = best.worst();
      if (!worst?.file || estimate >= worst.estimate) best.add({ file, text, base, alias, estimate, key: file.entry.path, rank: file.rank });
      return true;
    };
    for (const file of narrow ? narrow.files : candidates) {
      let matchedName = false;
      for (const f of file.fields) if (offer(file, f.text, f.base, f.alias)) matchedName = true;
      if (!matchedName && matchPaths) matchedName = offer(file, file.path, 0);
      if (!matchedName) continue;
      kept.push(file);
      if (file.exactTitle === lower || file.exactName === lower || file.exactPath === lower || file.exactPath === lower + '.md') exact = true;
    }
    for (const name of narrow ? narrow.names : unresolved) {
      const text = prep(name);
      const score = candidateScore(pq.lower, text);
      if (score === null) continue;
      names.push(name);
      best.add({ text, base: 50, estimate: score + 50, key: name, rank: 1e9 });
    }
    const byFile = new Map<VaultEntry, NoteItem & { kind: 'file' }>();
    for (const candidate of best.items()) {
      const { file, text, base, alias } = candidate;
      const e = file?.entry;
      const m = fuzzyMatchPrepared(pq, prep(text.original));
      if (!m) continue;
      let score = m.score + base;
      if (m.ranges[0]?.[0] === 0) score += BONUS_PREFIX;
      if (text.lower === pq.lower) score += BONUS_EXACT;
      if (!e) {
        scored.push({ kind: 'unresolved', name: text.original, ranges: m.ranges, score });
        continue;
      }
      score += file!.boost;
      const previous = byFile.get(e);
      if (!previous || score > previous.score || (score === previous.score && !alias)) {
        byFile.set(e, { kind: 'file', entry: e, title: titleOf(e), ranges: base && text !== file!.nameText ? m.ranges : undefined, alias, score });
      }
    }
    scored.push(...byFile.values());
    narrowFrom = { query: pq.lower, paths: matchPaths, files: kept, names };
    // Every note on disk comes before a link to a note that does not exist, however well the link's name matches.
    // Ties keep a fixed order (recent first, then shorter and alphabetical names) so rows do not jump while typing.
    const tier = (it: NoteItem) => (it.kind === 'file' ? 0 : 1);
    const key = (it: NoteItem) => (it.kind === 'file' ? it.entry.path : it.kind === 'unresolved' ? it.name : '');
    const rank = (it: NoteItem) => (it.kind === 'file' ? (recentRank.get(it.entry.path) ?? 1e9) : 1e9);
    scored.sort((a, b) => tier(a) - tier(b) || b.score - a.score || rank(a) - rank(b) || key(a).length - key(b).length || key(a).localeCompare(key(b)));
    matched = kept.length + names.length;
    const out: NoteItem[] = scored.slice(0, MAX);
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

  const noteFiles = files.filter((f) => MARKDOWN_EXTS.has(f.ext)).length;
  return {
    query(q) {
      const list = items(q);
      return { sections: [{ id: 'notes', items: list }], matches: q.trim() ? matched : noteFiles, total: noteFiles };
    },
    render: (it) => {
      if (it.kind === 'create') return <SuggestRow icon="file-plus" title={`Create "${it.name}"`} aside={<Kbd>⇧↵</Kbd>} />;
      if (it.kind === 'unresolved') return <SuggestRow icon="file-question" title={it.name} ranges={it.ranges} note="Not created yet" muted />;
      const folder = dirname(it.entry.path);
      return (
        <SuggestRow
          icon={MARKDOWN_EXTS.has(it.entry.ext) ? 'file-text' : 'file'}
          title={titles ? it.title : it.alias ?? it.title}
          ranges={titles && it.alias ? undefined : it.ranges}
          note={
            <Show when={it.title !== fileName(it.entry) || it.alias || folder} fallback={undefined}>
              {it.title !== fileName(it.entry) ? it.entry.path : it.alias ? `${it.title}${folder ? ` in ${folder}` : ''}` : folder}
            </Show>
          }
          aside={!MARKDOWN_EXTS.has(it.entry.ext) ? <span class="sg-badge">{it.entry.ext}</span> : undefined}
        />
      );
    },
    choose(it, ev) {
      if (ev.shift && lastQuery.trim()) return void create(lastQuery.trim(), ev.mod);
      if (it.kind === 'create' || it.kind === 'unresolved') return void create(it.name, ev.mod);
      void app.workspace.openFile(it.entry.path, { target: ev.mod && ev.alt ? 'split-right' : ev.mod ? 'tab' : 'current' });
    },
    emptyText: 'No notes found',
    noun: 'notes',
    hints: [
      { key: app.commands.label('Enter'), label: 'open' },
      { key: app.commands.label('Mod+Enter'), label: 'new tab' },
      { key: app.commands.label('Shift+Enter'), label: 'create' },
    ],
  };
}
