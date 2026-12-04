import { Show } from 'solid-js';
import type { App } from '@/core/app';
import type { Leaf } from '@/ui/api';
import { Icon } from '@/ui/Icon';
import type { GitStore } from '../api';
import { noteName } from '../diff/labels';
import { openNoteChanges } from '../diff/noteDiff';
import { fileChange, plural } from '../entryModel';
import type { NoteStats } from '../gutter/noteStats';

/** The "Changes" control in a note's header row. It opens that note's diff and shows the line counts the editor gutter already has. */
export function NoteChangesBadge(props: { app: App; store: GitStore; stats: NoteStats; leaf: Leaf }) {
  const path = () => props.leaf.viewState().file ?? '';
  const change = () => fileChange(props.store.status(), props.store.toRepoPath(path()));
  const counts = () => {
    const s = props.stats.get(path());
    return s && (s.added || s.removed) && !change()?.untracked ? s : undefined;
  };
  const word = () => (change()?.untracked ? 'New' : change()?.conflicted ? 'Conflict' : 'Changes');
  const label = () => {
    const c = counts();
    const base = `Open changes of ${noteName(path())}`;
    return c ? `${base}: ${plural(c.added, 'line')} added, ${plural(c.removed, 'line')} removed` : base;
  };
  const tip = () => {
    const c = change();
    if (!c) return '';
    const state = c.untracked ? 'New note, not tracked yet' : c.conflicted ? 'Has merge conflicts' : c.worktree === '.' ? 'Staged changes' : c.index === '.' ? 'Uncommitted changes' : 'Staged and unstaged changes';
    return `${state}. Click to open the diff.`;
  };
  return (
    <button type="button" class="gh-note-changes" data-testid="git-note-changes" title={tip()} aria-label={label()} onClick={() => void openNoteChanges(props.app, props.store, path())}>
      <Icon name="git-compare" size={13} />
      <span class="gh-note-changes-word">{word()}</span>
      <Show when={counts()}>
        {(c) => (
          <span class="gh-note-changes-counts" aria-hidden="true">
            <span class="gh-count-add">+{c().added}</span>
            <span class="gh-count-del">−{c().removed}</span>
          </span>
        )}
      </Show>
    </button>
  );
}
