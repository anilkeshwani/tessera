import type { App } from '@/core/app';
import { runBulk } from '../shared/bulk/BulkDialog';
import type { BulkJob } from '../shared/bulk/engine';
import { searchState } from '../search/state';
import { isValidTagName } from './tagLogic';
import { applyTagChange, type TagChange } from './tagRewrite';

/** Runs a vault search for a tag in the Search pane. With `toggle`, adds or removes the tag term in the current query. */
export function searchTag(app: App, tag: string, toggle = false): void {
  const term = `tag:${tag}`;
  if (toggle) {
    const st = searchState(app);
    const parts = st.query().split(/\s+/).filter(Boolean);
    const next = parts.includes(term) ? parts.filter((p) => p !== term) : [...parts, term];
    st.setQuery(next.join(' '));
    app.workspace.revealPane('search');
    return;
  }
  window.dispatchEvent(new CustomEvent('tessera:search', { detail: { query: term } }));
  app.workspace.revealPane('search');
}

const bare = (t: string) => t.trim().replace(/^#/, '');
const INVALID = 'Tag names use letters, numbers, "_", "-" and "/", and need at least one non-numeric character';

type Kind = 'rename' | 'merge' | 'nest' | 'delete';

const LABELS: Record<Kind, { action: string; undo: string }> = {
  rename: { action: 'Rename tag', undo: 'Undo tag rename' },
  merge: { action: 'Merge tags', undo: 'Undo tag merge' },
  nest: { action: 'Move tag', undo: 'Undo tag move' },
  delete: { action: 'Delete tag', undo: 'Undo tag delete' },
};

/** Builds the bulk job for one tag change. Candidates come from the index, nested children included. */
export function tagJob(app: App, kind: Kind, from: string, to = ''): BulkJob {
  const f = bare(from);
  const t = bare(to);
  const change: TagChange = kind === 'delete' ? { kind: 'delete', tag: f } : { kind: 'rename', from: f, to: t };
  const titles: Record<Kind, [string, string]> = {
    rename: [`Rename #${f} to #${t}`, `Renamed #${f} to #${t}`],
    merge: [`Merge #${f} into #${t}`, `Merged #${f} into #${t}`],
    nest: [`Move #${f} to #${t}`, `Moved #${f} to #${t}`],
    delete: [`Delete #${f} from all notes`, `Deleted #${f}`],
  };
  let warning: string | undefined;
  const counts = app.metadata.tagCounts();
  const target = '#' + t.toLowerCase();
  if (kind !== 'delete' && t.toLowerCase() !== f.toLowerCase() && counts.has(target)) {
    const n = counts.get(target)!;
    warning = `#${t} already exists in ${n === 1 ? '1 note' : `${n.toLocaleString()} notes`}. Notes with both tags keep one, so #${f} is merged into #${t}.`;
  }
  if (kind === 'delete') warning = `Nested tags such as #${f}/child are removed too. Tags in code stay as they are.`;
  return {
    title: titles[kind][0],
    action: LABELS[kind].action,
    done: titles[kind][1],
    undoLabel: LABELS[kind].undo,
    unit: ['tag', 'tags'],
    paths: app.metadata.filesWithTag(f),
    transform: (text) => applyTagChange(text, change),
    warning,
    danger: kind === 'delete',
  };
}

function validTarget(app: App, from: string, to: string): boolean {
  if (!to) return false;
  if (!isValidTagName(to)) {
    app.ui.notice(INVALID, { kind: 'error' });
    return false;
  }
  if (to.toLowerCase() === bare(from).toLowerCase() && to === bare(from)) return false;
  return true;
}

/** Asks for a new name, then previews and applies the rename (a merge when the name exists). */
export async function renameTagInVault(app: App, tag: string): Promise<void> {
  const f = bare(tag);
  const input = await app.ui.prompt({ title: `Rename #${f}`, value: f, confirmLabel: 'Preview' });
  if (input === null) return;
  const to = bare(input);
  if (!validTarget(app, f, to)) return;
  const exists = to.toLowerCase() !== f.toLowerCase() && app.metadata.tagCounts().has('#' + to.toLowerCase());
  await runBulk(app, tagJob(app, exists ? 'merge' : 'rename', f, to));
}

/**
 * Picks a tag with the fuzzy picker. With `allowNew`, the typed text is offered as a new tag.
 * The promise settles only when a tag is chosen; closing the picker leaves it pending.
 */
export function pickTag(app: App, opts: { placeholder: string; exclude?: string; allowNew?: boolean }): Promise<string | null> {
  return new Promise((resolve) => {
    const ex = opts.exclude ? bare(opts.exclude).toLowerCase() : null;
    const all = [...app.metadata.tagCounts()].map(([t, count]) => ({ tag: t.slice(1), count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
    app.ui.suggest<TagChoice>({
      placeholder: opts.placeholder,
      items: (q) => {
        const query = bare(q).toLowerCase();
        const list: TagChoice[] = all.filter((c) => c.tag !== ex && (!ex || !c.tag.startsWith(ex + '/')) && c.tag.includes(query)).slice(0, 200);
        if (opts.allowNew && query && isValidTagName(query) && !all.some((c) => c.tag === query)) list.unshift({ tag: bare(q), count: 0, create: true });
        return list;
      },
      render: (c) => choiceRow(c),
      onChoose: (c) => resolve(c.tag),
      instructions: [{ key: '\u21b5', label: 'to choose' }],
      emptyText: 'No tags match',
    });
  });
}

interface TagChoice {
  tag: string;
  count: number;
  create?: boolean;
}

function choiceRow(c: TagChoice): HTMLElement {
  const el = document.createElement('div');
  el.className = 'tg-choice';
  const name = document.createElement('span');
  name.className = 'tg-choice-name';
  name.textContent = c.create ? `New tag #${c.tag}` : `#${c.tag}`;
  el.appendChild(name);
  if (!c.create) {
    const n = document.createElement('span');
    n.className = 'ps-count';
    n.textContent = String(c.count);
    el.appendChild(n);
  }
  return el;
}

/** Merges `tag` into another tag, picked when not given. */
export async function mergeTagInVault(app: App, tag: string, into?: string): Promise<void> {
  const target = into ?? (await pickTag(app, { placeholder: `Merge #${bare(tag)} into...`, exclude: tag }));
  if (!target || !validTarget(app, tag, bare(target))) return;
  await runBulk(app, tagJob(app, 'merge', tag, target));
}

/** Moves `tag` under a parent tag ("work" under "areas" becomes "areas/work"), picked when not given. */
export async function nestTagInVault(app: App, tag: string, parent?: string): Promise<void> {
  const p = parent ?? (await pickTag(app, { placeholder: `Move #${bare(tag)} under...`, exclude: tag, allowNew: true }));
  if (!p) return;
  const leaf = bare(tag).split('/').pop()!;
  const to = `${bare(p)}/${leaf}`;
  if (!validTarget(app, tag, to)) return;
  await runBulk(app, tagJob(app, app.metadata.tagCounts().has('#' + to.toLowerCase()) ? 'merge' : 'nest', tag, to));
}

export async function deleteTagInVault(app: App, tag: string): Promise<void> {
  await runBulk(app, tagJob(app, 'delete', tag));
}

/** Creates a note whose properties list the tag, and opens it. */
export async function newNoteWithTag(app: App, tag: string): Promise<void> {
  const t = bare(tag);
  const entry = await app.files.createNote({ content: `---\ntags:\n  - ${t}\n---\n`, sourcePath: app.workspace.activeFile() });
  await app.workspace.openFile(entry.path);
}

/** Palette commands: pick a tag, then run the action. */
export function tagCommands(app: App) {
  const pickThen = (placeholder: string, run: (tag: string) => Promise<void>) => async () => {
    const tag = await pickTag(app, { placeholder });
    if (tag) await run(tag);
  };
  return [
    { id: 'tags-view:rename-tag', name: 'Tags: Rename tag...', icon: 'pencil', run: pickThen('Tag to rename...', (t) => renameTagInVault(app, t)) },
    { id: 'tags-view:merge-tags', name: 'Tags: Merge tags...', icon: 'tags', run: pickThen('Tag to merge...', (t) => mergeTagInVault(app, t)) },
    { id: 'tags-view:delete-tag', name: 'Tags: Delete tag...', icon: 'trash-2', run: pickThen('Tag to delete from all notes...', (t) => deleteTagInVault(app, t)) },
  ];
}
