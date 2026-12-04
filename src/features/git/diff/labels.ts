import type { GitDiffRequest } from '@/platform/gitNative';
import { shortHash } from '../history/format';

/** "Alpha" for "notes/Alpha.md": the note name a tab title shows. */
export function noteName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/i, '');
}

/** Tab titles: "Changes: Note", "Staged: Note", "abc1234: Note" for one file; short names for many. */
export const diffTitle = {
  worktree: (path?: string) => (path ? `Changes: ${noteName(path)}` : 'Changes'),
  staged: (path?: string) => (path ? `Staged: ${noteName(path)}` : 'Staged changes'),
  head: (path?: string) => (path ? `Uncommitted: ${noteName(path)}` : 'All changes'),
  commit: (hash: string, opts: { path?: string; subject?: string } = {}) => `${shortHash(hash)}: ${opts.path ? noteName(opts.path) : opts.subject || 'Commit'}`,
  stash: (ref: string, message?: string) => `${ref}: ${message || 'Stash'}`,
};

export interface DiffSides {
  /** What the left side (removed lines) shows. */
  from: string;
  /** What the right side (added lines) shows. */
  to: string;
  /** What the diff covers, in words. */
  scope: string;
}

/** The two revisions a diff compares and its scope, for the line above the diff. */
export function diffSides(req: GitDiffRequest): DiffSides {
  const files = req.paths?.length;
  const scope = files ? (files === 1 ? 'One file' : `${files} files`) : 'All files';
  switch (req.kind) {
    case 'worktree':
      return { from: 'Index', to: 'Working tree', scope };
    case 'staged':
      return { from: 'HEAD', to: 'Index', scope };
    case 'head':
      return { from: 'HEAD', to: 'Working tree', scope };
    case 'commit':
      return { from: req.ref ? `${shortRef(req.ref)}^` : 'Parent', to: req.ref ? shortRef(req.ref) : 'Commit', scope };
    case 'stash':
      return { from: 'Base commit', to: req.ref ?? 'Stash', scope };
    case 'range':
      return { from: req.from ? shortRef(req.from) : 'Start', to: req.to ? shortRef(req.to) : 'End', scope };
  }
}

const shortRef = (ref: string) => (/^[0-9a-f]{12,40}$/.test(ref) ? shortHash(ref) : ref);

/** One sentence for the sides, for a tooltip and a screen reader. */
export function describeSides(req: GitDiffRequest): string {
  const s = diffSides(req);
  return `${s.to} compared with ${s.from}`;
}

/** What a diff with no files says: a title and a hint about where changes would come from. */
export function emptyDiff(req: GitDiffRequest): { title: string; hint: string } {
  const one = req.paths?.length === 1;
  switch (req.kind) {
    case 'worktree':
      return { title: one ? 'No unstaged changes in this note' : 'No unstaged changes', hint: 'The working tree matches the index.' };
    case 'staged':
      return { title: one ? 'Nothing from this note is staged' : 'Nothing is staged', hint: 'Stage changes in Source control to review them here.' };
    case 'head':
      return { title: one ? 'No uncommitted changes in this note' : 'No uncommitted changes', hint: 'The working tree matches HEAD.' };
    case 'commit':
      return { title: 'This commit changes no files', hint: 'Merge commits and empty commits show no diff against their first parent.' };
    case 'stash':
      return { title: 'This stash changes no files', hint: 'The stash holds no tracked changes.' };
    case 'range':
      return { title: 'No differences', hint: 'The two revisions have the same content.' };
  }
}
