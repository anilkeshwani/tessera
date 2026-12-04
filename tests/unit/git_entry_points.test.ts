import { describe, expect, it } from 'vitest';
import type { GitFileChange, GitStatus } from '@/platform/gitNative';
import type { MenuItem } from '@/ui/api';
import { diffSides, diffTitle, noteName } from '@/features/git/diff/labels';
import { statusMenu } from '@/features/git/entryMenu';
import { branchLabel, hasChanges, hasHistory, noteDiffKind, noteMenu, stateWords, statusTooltip } from '@/features/git/entryModel';
import { createNoteStats } from '@/features/git/gutter/noteStats';

const file = (path: string, over: Partial<GitFileChange> = {}): GitFileChange => ({ path, index: '.', worktree: 'M', untracked: false, conflicted: false, ...over });
const status = (over: Partial<GitStatus> = {}): GitStatus => ({
  branch: 'main',
  head: 'abc1234def5678',
  upstream: 'origin/main',
  ahead: 0,
  behind: 0,
  describe: 'abc1234',
  operation: null,
  stashCount: 0,
  files: [],
  ...over,
});

type Row = Exclude<MenuItem, { type: 'separator' }>;
const rows = (items: MenuItem[]) => items.filter((m): m is Row => m.type !== 'separator');
const byLabel = (items: MenuItem[], start: string) => rows(items).find((m) => m.label.startsWith(start))!;
const ctx = (s: GitStatus, over: { activePath?: string | null; busy?: boolean } = {}) => {
  const ran: string[] = [];
  return { ran, items: statusMenu({ status: s, activePath: over.activePath ?? null, busy: over.busy ?? false, run: (id) => ran.push(id), hotkey: () => undefined }) };
};

describe('statusMenu', () => {
  it('lists the entry points first, then a separator, then the frequent actions', () => {
    const { items } = ctx(status({ files: [file('A.md')] }), { activePath: 'A.md' });
    const sep = items.findIndex((m) => m.type === 'separator');
    expect(rows(items.slice(0, sep)).map((m) => m.label)).toEqual(['Open source control', 'Open all changes (1 file)', 'Open changes of current note', 'Open changes of last commit', 'Show history']);
    expect(rows(items.slice(sep)).map((m) => m.label)).toEqual(['Commit...', 'Pull', 'Push', 'Sync', 'Switch branch...']);
  });

  it('puts the changed-file count in the all-changes label and disables it when the tree is clean', () => {
    const many = ctx(status({ files: [file('A.md'), file('B.md'), file('C.md', { untracked: true })] }));
    expect(byLabel(many.items, 'Open all changes').label).toBe('Open all changes (3 files)');
    expect(byLabel(many.items, 'Open all changes').disabled).toBe(false);
    const clean = ctx(status());
    expect(byLabel(clean.items, 'Open all changes')).toMatchObject({ label: 'Open all changes', disabled: true });
  });

  it('enables the note item only when the active note has changes', () => {
    const s = status({ files: [file('A.md')] });
    expect(byLabel(ctx(s, { activePath: 'A.md' }).items, 'Open changes of current note').disabled).toBe(false);
    expect(byLabel(ctx(s, { activePath: 'B.md' }).items, 'Open changes of current note').disabled).toBe(true);
    expect(byLabel(ctx(s, { activePath: null }).items, 'Open changes of current note').disabled).toBe(true);
    const staged = status({ files: [file('A.md', { index: 'M', worktree: '.' })] });
    expect(byLabel(ctx(staged, { activePath: 'A.md' }).items, 'Open changes of current note').disabled).toBe(false);
  });

  it('shows ahead and behind counts in Push and Pull and disables Pull without an upstream', () => {
    const s = ctx(status({ ahead: 2, behind: 1 }));
    expect(byLabel(s.items, 'Push').label).toBe('Push (2 commits ahead)');
    expect(byLabel(s.items, 'Pull').label).toBe('Pull (1 commit behind)');
    const none = ctx(status({ upstream: null }));
    expect(byLabel(none.items, 'Pull')).toMatchObject({ label: 'Pull (no upstream branch)', disabled: true });
    expect(byLabel(none.items, 'Publish branch').disabled).toBe(false);
  });

  it('disables the repository actions in a repository without commits', () => {
    const { items } = ctx(status({ head: null, branch: 'main', upstream: null }));
    for (const l of ['Open changes of last commit', 'Show history', 'Publish branch']) expect(byLabel(items, l).disabled, l).toBe(true);
    expect(byLabel(items, 'Switch branch').disabled).toBe(false);
  });

  it('disables actions that change the repository while an operation runs', () => {
    const { items } = ctx(status({ files: [file('A.md')], ahead: 1 }), { busy: true });
    for (const l of ['Commit', 'Pull', 'Push', 'Sync']) expect(byLabel(items, l).disabled, l).toBe(true);
    expect(byLabel(items, 'Open source control').disabled).toBe(false);
  });

  it('offers continue and abort while a merge waits', () => {
    const { items } = ctx(status({ operation: 'merge' }));
    expect(rows(items).map((m) => m.label)).toEqual(expect.arrayContaining(['Continue merge', 'Abort merge']));
  });

  it('runs the existing command ids', () => {
    const s = status({ files: [file('A.md')], ahead: 1 });
    const { items, ran } = ctx(s, { activePath: 'A.md' });
    for (const m of rows(items)) m.onClick?.();
    expect(ran).toEqual(['git:open', 'git:open-all-changes', 'git:open-changes', 'git:open-last-commit', 'git:show-history', 'git:commit', 'git:pull', 'git:push', 'git:sync', 'git:checkout']);
  });

  it('writes sentence-case labels without dashes', () => {
    const { items } = ctx(status({ files: [file('A.md')], operation: 'rebase' }), { activePath: 'A.md' });
    for (const m of rows(items)) {
      expect(m.label).not.toMatch(/[–—]/);
      expect(m.label).toMatch(/^[A-Z][^A-Z]*$/);
    }
  });
});

describe('status wording', () => {
  it('reads the branch and state in words', () => {
    expect(stateWords(status({ files: [file('A.md'), file('B.md')], ahead: 1 }))).toBe('main, 2 changed files, 1 commit ahead');
    expect(stateWords(status({ behind: 3 }))).toBe('main, no changes, 3 commits behind');
    expect(stateWords(status({ upstream: null }))).toBe('main, no changes, no upstream branch');
    expect(stateWords(status({ operation: 'merge' }))).toContain('merge in progress');
    expect(stateWords(status({ branch: null }))).toBe('detached abc1234, no changes, up to date');
  });

  it('names the branch states and says what a click does', () => {
    expect(branchLabel(status({ branch: null, head: null }))).toBe('No commits');
    expect(statusTooltip(status())).toMatch(/^Git actions: /);
    expect(statusTooltip(status({ files: [file('A.md')] }))).toContain('1 changed file');
  });
});

describe('note changes', () => {
  it('finds a changed file by repository path', () => {
    const s = status({ files: [file('notes/A.md')] });
    expect(hasChanges(s, 'notes/A.md')).toBe(true);
    expect(hasChanges(s, 'notes/B.md')).toBe(false);
    expect(hasChanges(null, 'notes/A.md')).toBe(false);
    expect(hasChanges(s, null)).toBe(false);
  });

  it('chooses the staged diff only when nothing differs in the working tree', () => {
    expect(noteDiffKind(file('A.md'))).toBe('worktree');
    expect(noteDiffKind(file('A.md', { index: 'M', worktree: '.' }))).toBe('staged');
    expect(noteDiffKind(file('A.md', { index: 'M', worktree: 'M' }))).toBe('worktree');
    expect(noteDiffKind(file('A.md', { index: '.', worktree: '.', untracked: true }))).toBe('worktree');
  });

  it('offers Open changes for changed files and Show history for files that exist in HEAD', () => {
    const s = status({ files: [file('A.md'), file('New.md', { untracked: true }), file('Added.md', { index: 'A', worktree: '.' })] });
    const labels = (p: string) => noteMenu({ status: s, repoPaths: [p], run: () => {} }).map((m) => (m as Row).label);
    expect(labels('A.md')).toEqual(['Open changes', 'Show history']);
    expect(labels('Clean.md')).toEqual(['Show history']);
    expect(labels('New.md')).toEqual(['Open changes']);
    expect(labels('Added.md')).toEqual(['Open changes']);
    expect(hasHistory(status({ head: null }), 'A.md')).toBe(false);
  });

  it('hides Show history for paths a probe found empty', () => {
    const s = status({ files: [] });
    const items = noteMenu({ status: s, repoPaths: ['Ignored.md'], noHistory: new Set(['Ignored.md']), run: () => {} });
    expect(items).toEqual([]);
  });

  it('offers nothing for a selection of several files or outside a repository', () => {
    const s = status({ files: [file('A.md')] });
    expect(noteMenu({ status: s, repoPaths: ['A.md', 'B.md'], run: () => {} })).toEqual([]);
    expect(noteMenu({ status: null, repoPaths: ['A.md'], run: () => {} })).toEqual([]);
  });

  it('passes the action and the repository path to run', () => {
    const calls: string[] = [];
    const items = noteMenu({ status: status({ files: [file('A.md')] }), repoPaths: ['A.md'], run: (w, p) => calls.push(`${w}:${p}`) });
    for (const m of items) (m as Row).onClick?.();
    expect(calls).toEqual(['open-changes:A.md', 'show-history:A.md']);
  });
});

describe('note line stats', () => {
  it('sums added and removed lines and drops them on null', () => {
    const stats = createNoteStats();
    stats.set('A.md', [
      { oldStart: 0, oldCount: 1, newStart: 0, newCount: 3 },
      { oldStart: 9, oldCount: 2, newStart: 11, newCount: 0 },
    ]);
    expect(stats.get('A.md')).toEqual({ added: 3, removed: 3 });
    stats.set('A.md', null);
    expect(stats.get('A.md')).toBeUndefined();
  });

  it('notifies only when the counts change', () => {
    const stats = createNoteStats();
    const hunks = [{ oldStart: 0, oldCount: 0, newStart: 0, newCount: 1 }];
    stats.set('A.md', hunks);
    const v = stats.version();
    stats.set('A.md', [{ oldStart: 4, oldCount: 0, newStart: 4, newCount: 1 }]);
    expect(stats.version()).toBe(v);
  });
});

describe('diff labels', () => {
  it('titles tabs by what they show', () => {
    expect(diffTitle.worktree('notes/Alpha.md')).toBe('Changes: Alpha');
    expect(diffTitle.staged('notes/Alpha.md')).toBe('Staged: Alpha');
    expect(diffTitle.worktree()).toBe('Changes');
    expect(diffTitle.staged()).toBe('Staged changes');
    expect(diffTitle.head()).toBe('All changes');
    expect(diffTitle.commit('abc1234def5678', { path: 'a/Alpha.md' })).toBe('abc1234: Alpha');
    expect(diffTitle.commit('abc1234def5678', { subject: 'Fix typo' })).toBe('abc1234: Fix typo');
    expect(diffTitle.stash('stash@{0}', 'WIP')).toBe('stash@{0}: WIP');
    expect(noteName('x/y/Report.v2.md')).toBe('Report.v2');
    expect(noteName('image.png')).toBe('image.png');
  });

  it('names the two sides a diff compares', () => {
    expect(diffSides({ kind: 'worktree' })).toEqual({ from: 'Index', to: 'Working tree', scope: 'All files' });
    expect(diffSides({ kind: 'staged', paths: ['A.md'] })).toEqual({ from: 'HEAD', to: 'Index', scope: 'One file' });
    expect(diffSides({ kind: 'head' }).to).toBe('Working tree');
    expect(diffSides({ kind: 'commit', ref: 'abc1234def5678abc1234def5678abc1234def56' })).toMatchObject({ from: 'abc1234^', to: 'abc1234' });
    expect(diffSides({ kind: 'commit', ref: 'HEAD' })).toMatchObject({ from: 'HEAD^', to: 'HEAD' });
  });
});
