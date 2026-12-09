import type { App } from '@/core/app';
import type { GitStore } from '../api';
import { fileChange, noteDiffKind, previousStatusPath } from '../entryModel';
import { flushNoteSaves } from '../store';
import { diffTitle } from './labels';
import { openDiff } from './open';

/**
 * Opens the diff of one note: the working tree against the index, or the index against HEAD when the
 * note has only staged changes. Pending edits are saved first so the diff matches what is on screen.
 */
export async function openNoteChanges(app: App, store: GitStore, vaultPath: string): Promise<void> {
  await flushNoteSaves(app);
  await store.refresh();
  const repoPath = store.toRepoPath(vaultPath);
  const change = fileChange(store.status(), repoPath);
  if (!change) {
    app.ui.notice('This note has no uncommitted changes');
    return;
  }
  const kind = noteDiffKind(change);
  openDiff(app, { request: { kind, paths: [repoPath] }, oldPath: previousStatusPath(change, kind), title: kind === 'staged' ? diffTitle.staged(repoPath) : diffTitle.worktree(repoPath), actions: true });
}
