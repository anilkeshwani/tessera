import { describe, expect, test } from 'vitest';
import type { App } from '@/core/app';
import type { GitFileChange, GitStatus, NativeGit } from '@/platform/gitNative';
import { datedMessage, dateLikeShell, groupChanges, primaryAction } from '@/features/git/commitState';
import { alignSplit, intraLine, pairLines } from '@/features/git/diff/model';
import { describeGitError, GitStoreImpl, noGitText } from '@/features/git/store';
import { paneRows } from '@/features/git/pane/tree';

const file = (path: string, over: Partial<GitFileChange> = {}): GitFileChange => ({ path, index: '.', worktree: 'M', untracked: false, conflicted: false, ...over });
const status = (over: Partial<GitStatus> = {}): GitStatus => ({ branch: 'main', head: 'abc', upstream: 'origin/main', ahead: 0, behind: 0, describe: null, operation: null, stashCount: 0, files: [], ...over });

/** A small in-memory NativeGit: only the calls the store makes. */
function fakeGit(delayMs = 5) {
  const calls = { status: 0 };
  let fail: Error | null = null;
  const git = {
    repoInfo: async () => ({ gitAvailable: true, gitVersion: '2', root: '/r', prefix: '' }),
    status: async () => {
      calls.status++;
      await new Promise((r) => setTimeout(r, delayMs));
      return status();
    },
    stage: async () => {
      if (fail) throw fail;
    },
    onChange: () => () => {},
  } as unknown as NativeGit;
  return { git, calls, setFail: (e: Error | null) => (fail = e) };
}

function fakeApp() {
  const notices: string[] = [];
  const app = { ui: { notice: (m: string) => notices.push(m) }, vault: { on: () => () => {} }, workspace: {} } as unknown as App;
  return { app, notices };
}

describe('git store', () => {
  test('concurrent refreshes collapse into one more read', async () => {
    const { git, calls } = fakeGit();
    const { app } = fakeApp();
    const store = new GitStoreImpl(app, git, 'v', async () => {});
    await Promise.all([store.refresh(), store.refresh(), store.refresh(), store.refresh()]);
    expect(calls.status).toBe(2);
    expect(store.status()?.branch).toBe('main');
  });

  test('run shows a mapped error, refreshes and resolves to undefined', async () => {
    const { git, calls, setFail } = fakeGit(0);
    const { app, notices } = fakeApp();
    const store = new GitStoreImpl(app, git, 'v', async () => {});
    setFail(new Error(`Error invoking remote method: ${JSON.stringify({ code: 'NO_IDENTITY', message: 'x', detail: '' })}`));
    const r = await store.run('Staging...', (g, id) => g.stage(id, ['a']));
    expect(r).toBeUndefined();
    expect(notices[0]).toMatch(/git config --global user\.name/);
    expect(calls.status).toBe(1);
    expect(store.busy()).toBeNull();
  });

  test('error codes map to next steps', () => {
    expect(describeGitError({ code: 'NO_UPSTREAM', message: '', detail: '' }).offer).toBe('publish');
    expect(describeGitError({ code: 'NON_FAST_FORWARD', message: '', detail: '' }).offer).toBe('pull');
    expect(describeGitError({ code: 'AUTH', message: '', detail: '' }).hint).toMatch(/SSH agent/);
    expect(describeGitError({ code: 'NO_GIT', message: '', detail: '' }).hint).toMatch(/xcode-select/);
  });

  test('a missing or too old Git is described for the machine that runs it', () => {
    const tooOld = { code: 'NO_GIT' as const, message: 'Git 2.25.1 is too old. Tessera needs Git 2.31 or newer.', detail: '' };
    const missing = { code: 'NO_GIT' as const, message: 'Git is not installed. Install the Xcode command line tools or Git from git-scm.com.', detail: '' };
    expect(describeGitError(missing)).toMatchObject({ message: 'Git is not installed' });
    expect(describeGitError(missing, undefined, true)).toEqual({ message: 'Git is not installed on the server', hint: 'Install Git 2.31 or newer on the server, then reopen the vault.' });
    expect(describeGitError(tooOld)).toMatchObject({ message: 'Git is too old', hint: expect.stringContaining('found Git 2.25.1 and needs Git 2.31 or newer') });
    expect(describeGitError(tooOld, undefined, true)).toEqual({ message: 'Git on the server is too old', hint: 'Tessera found Git 2.25.1 on the server and needs Git 2.31 or newer. Update Git there, then reopen the vault.' });
    expect(noGitText({ remote: true, found: '2.20.0' }).message).toBe('Git on the server is too old');
    expect(noGitText({ remote: false, found: null }).message).toBe('Git is not installed');
    expect(noGitText({ remote: false, found: null }).hint).toContain('xcode-select');
    expect(noGitText({ remote: false, found: null, mac: false }).hint).toBe('Install Git with your package manager, then reopen the vault.');
  });
});

describe('commit button', () => {
  test('follows staged, unstaged, upstream and sync state', () => {
    expect(primaryAction(status({ files: [file('a', { index: 'M', worktree: '.' })] }), false)).toMatchObject({ kind: 'commit', label: 'Commit', enabled: true });
    expect(primaryAction(status({ files: [file('a')] }), false)).toMatchObject({ kind: 'commit-all', label: 'Commit all' });
    expect(primaryAction(status({ upstream: null }), false)).toMatchObject({ kind: 'publish', label: 'Publish branch' });
    expect(primaryAction(status({ ahead: 2, behind: 1 }), false).label).toBe('Sync changes 1↓ 2↑');
    expect(primaryAction(status(), false)).toMatchObject({ kind: 'commit', enabled: false });
    expect(primaryAction(status({ files: [file('a', { index: 'M' })] }), true).enabled).toBe(false);
  });

  test('groups put partly staged files in both groups and untracked in changes', () => {
    const g = groupChanges([file('b', { index: 'M', worktree: 'M' }), file('u', { worktree: '.', untracked: true }), file('c', { conflicted: true })]);
    expect(g.staged.map((f) => f.path)).toEqual(['b']);
    expect(g.changes.map((f) => f.path)).toEqual(['b', 'u']);
    expect(g.merge.map((f) => f.path)).toEqual(['c']);
  });

  test('dated message matches date(1) layout and sorted porcelain body', () => {
    const d = new Date(2026, 11, 4, 7, 5, 9);
    expect(dateLikeShell(d, 'CET')).toBe('Fri Dec  4 07:05:09 CET 2026');
    const m = datedMessage([file('z.md', { index: 'M', worktree: '.' }), file('a.md', { index: 'A', worktree: '.' })], d);
    expect(m.split('\n').slice(2)).toEqual(['A  a.md', 'M  z.md']);
  });

  test('tree rows compress single-child folders', () => {
    const rows = paneRows([{ g: 'changes', title: 'Changes', files: [file('a/b/c.md'), file('a/b/d.md')] }], true, new Set());
    expect(rows.map((r) => (r.t === 'folder' ? `${r.name}/` : r.t === 'file' ? r.file.path : r.title))).toEqual(['Changes', 'a/b/', 'a/b/c.md', 'a/b/d.md']);
  });
});

describe('diff model', () => {
  test('intra-line emphasis marks the changed word only', () => {
    const e = intraLine('The quick brown fox', 'The quick red fox');
    expect(e.del).toEqual([[10, 15]]);
    expect(e.add).toEqual([[10, 13]]);
  });
  test('whitespace-only changes are flagged and unrelated lines get no emphasis', () => {
    expect(intraLine('a  b', 'a b').wsOnly).toBe(true);
    expect(intraLine('completely different', 'nothing alike here').add).toEqual([]);
  });
  test('side-by-side aligns removed and added blocks with fillers', () => {
    const L = (kind: 'context' | 'add' | 'del') => ({ kind, text: '', oldLine: null, newLine: null });
    const lines = [L('context'), L('del'), L('del'), L('add'), L('context'), L('add')];
    expect(alignSplit(lines)).toEqual([
      { left: 0, right: 0 },
      { left: 1, right: 3 },
      { left: 2, right: -1 },
      { left: 4, right: 4 },
      { left: -1, right: 5 },
    ]);
    expect(pairLines(lines)).toEqual([{ del: 1, add: 3 }]);
  });
});
