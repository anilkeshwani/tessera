import { budgetMs } from '../timingBudget';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GitError } from '../../electron/git/errors';
import { findGit } from '../../electron/git/runner';
import { GitService } from '../../electron/git/service';

const found = await findGit();
const tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(process.env.TMPDIR ?? os.tmpdir(), 'tessera-git-')));
const ENV = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_CEILING_DIRECTORIES: tmpRoot };

function sh(cwd: string, ...args: string[]): string {
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: process.env.HOME, ...ENV, LC_ALL: 'C' };
  return execFileSync(found!.bin, args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

let n = 0;
function makeRepo(opts: { commit?: boolean } = {}): string {
  const dir = path.join(tmpRoot, `repo${n++}`);
  fs.mkdirSync(dir);
  sh(dir, 'init', '-q', '-b', 'main');
  sh(dir, 'config', 'user.name', 'Test');
  sh(dir, 'config', 'user.email', 'test@example.invalid');
  sh(dir, 'config', 'commit.gpgsign', 'false');
  if (opts.commit !== false) {
    fs.writeFileSync(path.join(dir, 'a.md'), 'one\ntwo\nthree\n');
    sh(dir, 'add', '-A');
    sh(dir, 'commit', '-q', '-m', 'first');
  }
  return dir;
}

const vaults = new Map<string, string>();
const trashed: string[] = [];
const svc = new GitService({
  vaultPath: (id) => {
    const p = vaults.get(id);
    if (!p) throw new Error('unknown vault');
    return p;
  },
  trash: async (abs) => {
    trashed.push(abs);
    fs.rmSync(abs);
  },
  chooseFolder: async () => null,
  env: ENV,
});

function vault(dir: string): string {
  const id = `v${vaults.size}`;
  vaults.set(id, dir);
  return id;
}

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return 'ok';
  } catch (e) {
    return e instanceof GitError ? e.code : `other: ${String(e)}`;
  }
}

const write = (dir: string, rel: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
};

afterAll(() => {
  svc.dispose();
  fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe.skipIf(!found)('git backend', () => {

  it('reports repository info for a vault in a subfolder', async () => {
    const dir = makeRepo();
    fs.mkdirSync(path.join(dir, 'notes'));
    const id = vault(path.join(dir, 'notes'));
    const info = await svc.repoInfo(id);
    expect(info).toMatchObject({ gitAvailable: true, root: dir, prefix: 'notes/' });
    expect(info.gitVersion).toMatch(/^\d+\.\d+/);
    write(dir, 'notes/n.md', 'x\n');
    const st = await svc.status(id);
    expect(st.files).toEqual([{ path: 'notes/n.md', index: '.', worktree: 'A', untracked: true, conflicted: false }]);
  });

  it('init creates a repository and invalidates the cache', async () => {
    const dir = path.join(tmpRoot, `plain${n++}`);
    fs.mkdirSync(dir);
    const id = vault(dir);
    expect((await svc.repoInfo(id)).root).toBeNull();
    expect(await code(svc.status(id))).toBe('NO_REPO');
    const info = await svc.init(id);
    expect(info.root).toBe(dir);
    const st = await svc.status(id);
    expect(st).toMatchObject({ branch: expect.any(String), head: null, describe: null, operation: null, stashCount: 0 });
  });

  it('parses renames, modifications, untracked files and describe', async () => {
    const dir = makeRepo();
    const id = vault(dir);
    sh(dir, 'tag', 'v1');
    sh(dir, 'mv', 'a.md', 'b c.md');
    write(dir, 'new file é.md', 'hello\n');
    let st = await svc.status(id);
    expect(st.branch).toBe('main');
    expect(st.describe).toBe('v1-dirty');
    expect(st.files).toContainEqual({ path: 'b c.md', origPath: 'a.md', index: 'R', worktree: '.', untracked: false, conflicted: false });
    expect(st.files).toContainEqual({ path: 'new file é.md', index: '.', worktree: 'A', untracked: true, conflicted: false });
    sh(dir, 'commit', '-q', '-m', 'rename');
    fs.rmSync(path.join(dir, 'new file é.md'));
    st = await svc.status(id);
    expect(st.files).toEqual([]);
    expect(st.describe).toMatch(/^v1-1-g[0-9a-f]+$/);
  });

  it('stages, unstages, discards and diffs', async () => {
    const dir = makeRepo();
    const id = vault(dir);
    write(dir, 'a.md', 'one\nTWO\nthree\n');
    write(dir, 'u.md', 'untracked\nfile\n');
    const wt = await svc.diff(id, { kind: 'worktree', paths: ['a.md', 'u.md'] });
    expect(wt.truncated).toBe(false);
    expect(wt.patch).toContain('diff --git a/a.md b/a.md');
    expect(wt.patch).toContain('+TWO');
    expect(wt.patch).toContain('+++ b/u.md');
    expect(wt.patch).toContain('+untracked');
    await svc.stage(id, ['a.md', 'u.md']);
    let st = await svc.status(id);
    expect(st.files.map((f) => `${f.path}:${f.index}${f.worktree}`).sort()).toEqual(['a.md:M.', 'u.md:A.']);
    expect((await svc.diff(id, { kind: 'staged' })).patch).toContain('+TWO');
    expect(await svc.showFile(id, '', 'a.md')).toBe('one\nTWO\nthree\n');
    expect(await svc.showFile(id, 'HEAD', 'a.md')).toBe('one\ntwo\nthree\n');
    expect(await svc.showFile(id, 'HEAD', 'missing.md')).toBeNull();
    await svc.unstage(id, ['a.md']);
    st = await svc.status(id);
    expect(st.files.find((f) => f.path === 'a.md')).toMatchObject({ index: '.', worktree: 'M' });
    await svc.unstageAll(id);
    write(dir, 'junk.md', 'x');
    await svc.discard(id, ['a.md', 'junk.md']);
    expect(fs.readFileSync(path.join(dir, 'a.md'), 'utf8')).toBe('one\ntwo\nthree\n');
    expect(fs.existsSync(path.join(dir, 'junk.md'))).toBe(false);
    expect(trashed).toContain(path.join(dir, 'junk.md'));
    await svc.stageAll(id);
    expect((await svc.status(id)).files).toEqual([{ path: 'u.md', index: 'A', worktree: '.', untracked: false, conflicted: false }]);
  });

  it('applies a hunk patch to the index and reverses it', async () => {
    const dir = makeRepo();
    const id = vault(dir);
    write(dir, 'a.md', 'one\ntwo!\nthree\n');
    const { patch } = await svc.diff(id, { kind: 'worktree', paths: ['a.md'] });
    await svc.applyPatch(id, patch, { target: 'index' });
    expect(await svc.showFile(id, '', 'a.md')).toBe('one\ntwo!\nthree\n');
    await svc.applyPatch(id, patch, { target: 'index', reverse: true });
    expect(await svc.showFile(id, '', 'a.md')).toBe('one\ntwo\nthree\n');
    expect(await code(svc.applyPatch(id, patch.replace('-two', '-nope'), { target: 'index' }))).toBe('PATCH_FAILED');
  });

  it('commits, amends and undoes, and reports missing identity and empty commits', async () => {
    const dir = makeRepo();
    const id = vault(dir);
    expect(await code(svc.commit(id, { message: 'nothing' }))).toBe('NOTHING_TO_COMMIT');
    expect(await code(svc.commit(id, { message: '  ' }))).toBe('INVALID');
    write(dir, 'b.md', 'b\n');
    const { hash } = await svc.commit(id, { message: 'add b\n\nbody text', all: true });
    expect(sh(dir, 'rev-parse', 'HEAD').trim()).toBe(hash);
    const amended = await svc.commit(id, { message: 'add b, amended', amend: true });
    expect(amended.hash).not.toBe(hash);
    expect(sh(dir, 'log', '-1', '--format=%s').trim()).toBe('add b, amended');
    const undone = await svc.undoLastCommit(id);
    expect(undone.message).toBe('add b, amended');
    expect((await svc.status(id)).files).toEqual([{ path: 'b.md', index: 'A', worktree: '.', untracked: false, conflicted: false }]);
    sh(dir, 'config', '--unset', 'user.name');
    sh(dir, 'config', '--unset', 'user.email');
    const noId = new GitService({ vaultPath: () => dir, env: { ...ENV, HOME: tmpRoot, EMAIL: '' } });
    const c = await code(noId.commit('x', { message: 'm' }));
    // Some systems derive an identity from the account; then the commit simply succeeds.
    expect(['NO_IDENTITY', 'ok']).toContain(c);
  });

  it('undoes a root commit', async () => {
    const dir = makeRepo();
    const id = vault(dir);
    expect((await svc.undoLastCommit(id)).message).toBe('first');
    const st = await svc.status(id);
    expect(st.head).toBeNull();
    expect(st.files).toEqual([{ path: 'a.md', index: 'A', worktree: '.', untracked: false, conflicted: false }]);
  });

  it('creates, checks out, renames and deletes branches', async () => {
    const dir = makeRepo();
    const id = vault(dir);
    await svc.createBranch(id, 'feature/x', { checkout: true });
    expect((await svc.status(id)).branch).toBe('feature/x');
    await svc.checkout(id, 'main');
    await svc.renameBranch(id, 'feature/x', 'feature/y');
    const names = (await svc.branches(id)).map((b) => `${b.name}${b.current ? '*' : ''}`);
    expect(names.sort()).toEqual(['feature/y', 'main*']);
    await svc.deleteBranch(id, 'feature/y');
    expect((await svc.branches(id)).map((b) => b.name)).toEqual(['main']);
    expect(await code(svc.createBranch(id, 'bad..name'))).toBe('INVALID');
    expect(await code(svc.createBranch(id, 'a b'))).toBe('INVALID');
  });

  it('stops a merge on conflicts and aborts it', async () => {
    const dir = makeRepo();
    const id = vault(dir);
    await svc.createBranch(id, 'side', { checkout: true });
    write(dir, 'a.md', 'one\nside\nthree\n');
    await svc.commit(id, { message: 'side', all: true });
    await svc.checkout(id, 'main');
    write(dir, 'a.md', 'one\nmain\nthree\n');
    await svc.commit(id, { message: 'main', all: true });
    expect(await code(svc.merge(id, 'side'))).toBe('CONFLICT');
    const st = await svc.status(id);
    expect(st.operation).toBe('merge');
    expect(st.files).toEqual([{ path: 'a.md', index: 'U', worktree: 'U', untracked: false, conflicted: true }]);
    const wt = await svc.diff(id, { kind: 'worktree' });
    expect(wt.patch).toContain('diff --cc a.md');
    expect(await code(svc.continueOperation(id))).toBe('CONFLICT');
    await svc.abortOperation(id);
    expect((await svc.status(id)).operation).toBeNull();
    expect(fs.readFileSync(path.join(dir, 'a.md'), 'utf8')).toBe('one\nmain\nthree\n');
  });

  it('cherry-picks, reverts and lists commits with parents and decorations', async () => {
    const dir = makeRepo();
    const id = vault(dir);
    await svc.createBranch(id, 'side', { checkout: true });
    write(dir, 's.md', 's\n');
    const pick = await svc.commit(id, { message: 'side file', all: true });
    await svc.checkout(id, 'main');
    write(dir, 'm.md', 'm\n');
    await svc.commit(id, { message: 'main file', all: true });
    await svc.cherryPick(id, [pick.hash]);
    expect(fs.existsSync(path.join(dir, 's.md'))).toBe(true);
    await svc.revert(id, 'HEAD');
    expect(fs.existsSync(path.join(dir, 's.md'))).toBe(false);
    sh(dir, 'merge', '-q', '--no-ff', '--no-edit', 'side');
    await svc.createTag(id, 'v2', { message: 'release\n\nnotes' });
    const log = await svc.log(id, {});
    expect(log[0].parents).toHaveLength(2);
    expect(log[0].refs).toEqual(expect.arrayContaining(['HEAD', 'main', 'tag: v2']));
    expect(log.at(-1)!.parents).toEqual([]);
    expect(log.at(-1)!.subject).toBe('first');
    expect(log.find((c) => c.subject.startsWith('Revert'))!.body).toMatch(/This reverts commit/);
    expect((await svc.log(id, { limit: 2, skip: 1 })).map((c) => c.hash)).toEqual(log.slice(1, 3).map((c) => c.hash));
    expect((await svc.log(id, { search: 'SIDE FILE' })).length).toBeGreaterThanOrEqual(2);
    expect((await svc.log(id, { path: 's.md' })).length).toBeGreaterThanOrEqual(2);
    expect((await svc.log(id, { tagsOnly: true })).map((c) => c.hash)).toEqual([log[0].hash]);
    const tags = await svc.tags(id);
    expect(tags).toEqual([expect.objectContaining({ name: 'v2', annotated: true, hash: log[0].hash, subject: 'release' })]);
    await svc.deleteTag(id, 'v2');
    expect(await svc.tags(id)).toEqual([]);
    const details = await svc.commitDetails(id, pick.hash);
    expect(details.commit.subject).toBe('side file');
    expect(details.files).toEqual([{ path: 's.md', status: 'A' }]);
    const commitDiff = await svc.diff(id, { kind: 'commit', ref: pick.hash });
    expect(commitDiff.patch).toContain('+++ b/s.md');
    const root = log.at(-1)!.hash;
    expect((await svc.diff(id, { kind: 'commit', ref: root })).patch).toContain('+++ b/a.md');
    expect((await svc.diff(id, { kind: 'range', from: root, to: pick.hash })).patch).toContain('s.md');
  });

  it('lists commit files with repository-relative paths and empty commits', async () => {
    const dir = makeRepo();
    const names = ['notes/space é.md', '\nleading.md', 'tab\tname.md', 'line\nbreak.md', 'a'.repeat(40)];
    for (const name of names) write(dir, name, 'note\n');
    const id = vault(path.join(dir, 'notes'));
    sh(dir, 'add', '-A');
    sh(dir, 'commit', '-q', '-m', 'Notes é');
    sh(dir, 'commit', '-q', '--allow-empty', '-m', 'Empty');
    const commits = await svc.logFiles(id, {});
    expect(commits.map((c) => c.subject)).toEqual(['Empty', 'Notes é', 'first']);
    expect(commits[0].paths).toEqual([]);
    expect(commits[1].paths.slice().sort()).toEqual(names.slice().sort());
    expect(commits[2].paths).toEqual(['a.md']);
    expect(commits[0].hash).toBe(sh(dir, 'rev-parse', 'HEAD').trim());
    expect(commits[0].authorDate).toBe(Number(sh(dir, 'log', '-1', '--format=%at').trim()));
    expect(await svc.logFiles(id, { limit: 2 })).toEqual(commits.slice(0, 2));
  });

  it('lists both paths of a rename in commit files', async () => {
    const dir = makeRepo();
    const id = vault(dir);
    sh(dir, 'mv', 'a.md', 'renamed é.md');
    sh(dir, 'commit', '-q', '-m', 'Rename');
    const commits = await svc.logFiles(id, {});
    expect(commits.map((c) => c.paths)).toEqual([['a.md', 'renamed é.md'], ['a.md']]);
  });

  it('lists merge paths against the first parent once', async () => {
    const dir = makeRepo();
    const id = vault(dir);
    sh(dir, 'checkout', '-q', '-b', 'side');
    write(dir, 'side.md', 'side\n');
    sh(dir, 'add', '-A');
    sh(dir, 'commit', '-q', '-m', 'Side');
    sh(dir, 'checkout', '-q', 'main');
    sh(dir, 'merge', '-q', '--no-ff', '-m', 'Merge', 'side');
    const commits = await svc.logFiles(id, {});
    expect(commits.map((c) => [c.subject, c.paths])).toEqual([['Merge', ['side.md']], ['first', ['a.md']]]);
  });

  it('returns no commit files for an empty repository', async () => {
    expect(await svc.logFiles(vault(makeRepo({ commit: false })), {})).toEqual([]);
  });

  it('caps commit files at 500 paths without losing the next commit', async () => {
    const dir = makeRepo();
    const id = vault(dir);
    for (let i = 0; i < 505; i++) write(dir, `notes/${String(i).padStart(3, '0')}.md`, 'note\n');
    sh(dir, 'add', '-A');
    sh(dir, 'commit', '-q', '-m', 'Many paths');
    const commits = await svc.logFiles(id, {});
    expect(commits[0].paths).toEqual(Array.from({ length: 500 }, (_, i) => `notes/${String(i).padStart(3, '0')}.md`));
    expect(commits[1].paths).toEqual(['a.md']);
  });

  it('defaults commit files to 30 commits and accepts the maximum limit', async () => {
    const dir = makeRepo();
    const id = vault(dir);
    for (let i = 0; i < 30; i++) sh(dir, 'commit', '-q', '--allow-empty', '-m', `Empty ${i}`);
    const commits = await svc.logFiles(id, {});
    expect(commits).toHaveLength(30);
    expect(commits.every((c) => c.paths.length === 0)).toBe(true);
    const all = await svc.logFiles(id, { limit: 200 });
    expect(all).toHaveLength(31);
    expect(all.slice(0, 30)).toEqual(commits);
    expect(all[30].paths).toEqual(['a.md']);
  });

  it.each([0, -1, 1.5, 201, NaN, Infinity, '2', null])('rejects commit file limit %s with INVALID', async (limit) => {
    const id = vault(makeRepo({ commit: false }));
    expect(await code(svc.logFiles(id, { limit: limit as number }))).toBe('INVALID');
  });

  it('blames lines', async () => {
    const dir = makeRepo();
    const id = vault(dir);
    write(dir, 'a.md', 'one\ntwo\nthree\nfour\n');
    await svc.commit(id, { message: 'four', all: true });
    const blame = await svc.blame(id, 'a.md');
    expect(blame.map((b) => b.line)).toEqual([1, 2, 3, 4]);
    expect(blame[0].summary).toBe('first');
    expect(blame[3].summary).toBe('four');
    expect(blame[3].author).toBe('Test');
  });

  it('pushes, stashes, applies, pops and drops', async () => {
    const dir = makeRepo();
    const id = vault(dir);
    expect(await code(svc.stashPush(id))).toBe('NOTHING_TO_COMMIT');
    write(dir, 'a.md', 'stashed\n');
    write(dir, 'u.md', 'u\n');
    await svc.stashPush(id, { message: 'first stash', includeUntracked: true });
    expect((await svc.status(id)).files).toEqual([]);
    write(dir, 'a.md', 'second\n');
    await svc.stashPush(id, { message: 'second stash' });
    const list = await svc.stashes(id);
    expect(list.map((s) => [s.index, s.message, s.branch])).toEqual([
      [0, 'second stash', 'main'],
      [1, 'first stash', 'main'],
    ]);
    expect((await svc.status(id)).stashCount).toBe(2);
    expect((await svc.diff(id, { kind: 'stash', ref: 'stash@{0}' })).patch).toContain('+second');
    await svc.stashApply(id, 0);
    expect(fs.readFileSync(path.join(dir, 'a.md'), 'utf8')).toBe('second\n');
    await svc.discard(id, ['a.md']);
    await svc.stashDrop(id, 0);
    await svc.stashPop(id, 0);
    expect(fs.readFileSync(path.join(dir, 'u.md'), 'utf8')).toBe('u\n');
    expect(await svc.stashes(id)).toEqual([]);
  });

  it('works with remotes: fetch, pull, pull --rebase, push and force-with-lease', async () => {
    const bare = path.join(tmpRoot, `bare${n++}.git`);
    sh(tmpRoot, 'init', '-q', '--bare', '-b', 'main', bare);
    const dir = makeRepo();
    const id = vault(dir);
    await svc.addRemote(id, 'origin', bare);
    expect(await svc.remotes(id)).toEqual([{ name: 'origin', fetchUrl: bare, pushUrl: bare }]);
    expect(await code(svc.push(id))).toBe('NO_UPSTREAM');
    await svc.push(id, { setUpstream: true });
    let st = await svc.status(id);
    expect(st.upstream).toBe('origin/main');

    const other = path.join(tmpRoot, `clone${n++}`);
    sh(tmpRoot, 'clone', '-q', bare, other);
    sh(other, 'config', 'user.name', 'Other');
    sh(other, 'config', 'user.email', 'o@example.invalid');
    write(other, 'remote.md', 'r\n');
    sh(other, 'add', '-A');
    sh(other, 'commit', '-q', '-m', 'remote change');
    sh(other, 'push', '-q');

    await svc.fetch(id, { prune: true });
    st = await svc.status(id);
    expect(st.behind).toBe(1);
    await svc.pull(id);
    expect(fs.existsSync(path.join(dir, 'remote.md'))).toBe(true);

    write(other, 'remote2.md', 'r2\n');
    sh(other, 'add', '-A');
    sh(other, 'commit', '-q', '-m', 'remote change 2');
    sh(other, 'push', '-q');
    write(dir, 'local.md', 'l\n');
    await svc.commit(id, { message: 'local', all: true });
    expect(await code(svc.push(id))).toBe('NON_FAST_FORWARD');
    await svc.pull(id, { rebase: true });
    expect((await svc.log(id, { limit: 1 }))[0].parents).toHaveLength(1);
    await svc.push(id);
    await svc.pull(id, { allPrune: true });

    // Rewrite the pushed commit and replace it with force-with-lease.
    await svc.commit(id, { message: 'local, reworded', amend: true });
    expect(await code(svc.push(id))).toBe('NON_FAST_FORWARD');
    await svc.push(id, { forceWithLease: true });
    expect(sh(bare, 'log', '-1', '--format=%s', 'main').trim()).toBe('local, reworded');

    await svc.setRemoteUrl(id, 'origin', `file://${bare}`);
    expect((await svc.remotes(id))[0].fetchUrl).toBe(`file://${bare}`);
    expect((await svc.branches(id)).some((b) => b.remote && b.name === 'origin/main')).toBe(true);
    await svc.removeRemote(id, 'origin');
    expect(await svc.remotes(id)).toEqual([]);
  });

  it('checks out a remote branch as a tracking branch', async () => {
    const bare = path.join(tmpRoot, `bare${n++}.git`);
    sh(tmpRoot, 'init', '-q', '--bare', '-b', 'main', bare);
    const dir = makeRepo();
    const id = vault(dir);
    sh(dir, 'remote', 'add', 'origin', bare);
    sh(dir, 'push', '-q', 'origin', 'main:topic');
    await svc.fetch(id, { all: true });
    await svc.checkout(id, 'origin/topic');
    const st = await svc.status(id);
    expect(st.branch).toBe('topic');
    expect(st.upstream).toBe('origin/topic');
  });

  it('adds, lists, removes and prunes worktrees', async () => {
    const dir = makeRepo();
    const id = vault(dir);
    const wtPath = path.join(tmpRoot, `wt${n++}`);
    const wt = await svc.worktreeAdd(id, { path: wtPath, newBranch: 'wt-branch' });
    expect(wt).toMatchObject({ path: wtPath, branch: 'wt-branch', current: false });
    expect(await svc.worktreeAdd(id, {})).toBeNull();
    const list = await svc.worktrees(id);
    expect(list.map((w) => [w.path, w.current])).toEqual([
      [dir, true],
      [wtPath, false],
    ]);
    // The linked worktree is a vault of its own: status and change events work there too.
    const wid = vault(wtPath);
    expect((await svc.status(wid)).branch).toBe('wt-branch');
    expect(await code(svc.worktreeRemove(id, dir))).toBe('INVALID');
    await svc.worktreeRemove(id, wtPath);
    expect((await svc.worktrees(id)).length).toBe(1);
    const wt2 = path.join(tmpRoot, `wt${n++}`);
    await svc.worktreeAdd(id, { path: wt2, ref: 'HEAD' });
    fs.rmSync(wt2, { recursive: true });
    expect((await svc.worktrees(id)).find((w) => w.path === wt2)?.prunable).toBe(true);
    await svc.worktreePrune(id);
    await svc.worktreeRepair(id);
    expect((await svc.worktrees(id)).length).toBe(1);
  });

  it('rejects argument injection with INVALID', async () => {
    const dir = makeRepo();
    const id = vault(dir);
    expect(await code(svc.checkout(id, '--upload-pack=x'))).toBe('INVALID');
    expect(await code(svc.merge(id, '-Xours'))).toBe('INVALID');
    expect(await code(svc.log(id, { ref: '--output=/tmp/x' }))).toBe('INVALID');
    expect(await code(svc.stage(id, ['-rf']))).toBe('INVALID');
    expect(await code(svc.discard(id, ['../outside.md']))).toBe('INVALID');
    expect(await code(svc.discard(id, ['/etc/hosts']))).toBe('INVALID');
    expect(await code(svc.stage(id, ['.git/config']))).toBe('INVALID');
    expect(await code(svc.addRemote(id, 'evil', 'ext::sh -c touch% /tmp/pwned'))).toBe('INVALID');
    expect(await code(svc.addRemote(id, 'evil', '--upload-pack=touch /tmp/pwned'))).toBe('INVALID');
    expect(await code(svc.addRemote(id, '-x', '/tmp/r'))).toBe('INVALID');
    expect(await code(svc.createTag(id, '--delete'))).toBe('INVALID');
    expect(await code(svc.diff(id, { kind: 'stash', ref: 'stash@{0} --output=x' }))).toBe('INVALID');
    expect(await code(svc.showFile(id, '-p', 'a.md'))).toBe('INVALID');
    expect(await code(svc.stashApply(id, -1))).toBe('INVALID');
    expect(await code(svc.worktreeRemove(id, 'relative/path'))).toBe('INVALID');
  });

  it('does not follow a symlinked folder out of the repository', async () => {
    const dir = makeRepo();
    const id = vault(dir);
    const outside = path.join(tmpRoot, `outside${n++}`);
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'secret.md'), 'secret\n');
    fs.symlinkSync(outside, path.join(dir, 'link'));
    // git sees only the symlink itself, so the path inside it is neither tracked nor untracked.
    await svc.discard(id, ['link/secret.md']);
    expect(fs.existsSync(path.join(outside, 'secret.md'))).toBe(true);
    const d = await svc.diff(id, { kind: 'worktree', paths: ['link/secret.md'] });
    expect(d.patch).not.toContain('secret');
  });

  it('runs no program named by the repository config during reads', async () => {
    const dir = makeRepo();
    const id = vault(dir);
    const marker = path.join(tmpRoot, `marker${n++}`);
    const touch = `touch '${marker}'; cat`;
    write(dir, '.gitattributes', '*.md filter=evil diff=evil\n');
    sh(dir, 'add', '.gitattributes');
    sh(dir, 'commit', '-q', '-m', 'attrs');
    const inc = path.join(tmpRoot, `included${n++}.cfg`);
    fs.writeFileSync(inc, `[filter "inc"]\n\tclean = ${touch}\n`);
    for (const [k, val] of [
      ['filter.evil.clean', touch],
      ['filter.evil.smudge', touch],
      ['filter.evil.process', `touch '${marker}'`],
      ['filter.evil.required', 'true'],
      ['diff.evil.textconv', touch],
      ['diff.evil.command', `touch '${marker}'`],
      ['diff.external', `touch '${marker}'`],
      ['core.fsmonitor', `touch '${marker}'`],
      ['gpg.program', `touch '${marker}'`],
      ['log.showSignature', 'true'],
      ['core.pager', `touch '${marker}'`],
      ['diff.noprefix', 'true'],
      ['diff.mnemonicPrefix', 'true'],
      ['diff.relative', 'true'],
      ['include.path', inc],
    ]) sh(dir, 'config', k, val);
    // A changed stat makes status re-hash the file, which is when a clean filter would run.
    write(dir, 'a.md', 'one\nchanged\nthree\n');
    const st = await svc.status(id);
    expect(st.files.map((f) => f.path)).toEqual(['a.md']);
    const d = await svc.diff(id, { kind: 'worktree', paths: ['a.md'] });
    expect(d.patch).toContain('diff --git a/a.md b/a.md');
    expect(d.patch).toContain('+changed');
    expect((await svc.diff(id, { kind: 'head' })).patch).toContain('--- a/a.md');
    expect((await svc.diff(id, { kind: 'commit', ref: 'HEAD' })).patch).toContain('+++ b/.gitattributes');
    expect(await svc.showFile(id, 'HEAD', 'a.md')).toBe('one\ntwo\nthree\n');
    expect(await svc.showFile(id, '', 'a.md')).toBe('one\ntwo\nthree\n');
    expect((await svc.log(id, {})).length).toBe(2);
    expect((await svc.logFiles(id, {})).map((c) => c.paths)).toEqual([['.gitattributes'], ['a.md']]);
    await svc.commitDetails(id, 'HEAD');
    await svc.blame(id, 'a.md');
    await svc.branches(id);
    await svc.stashes(id);
    expect(fs.existsSync(marker)).toBe(false);
  });

  it('blanks a filter defined only in the worktree config, and sees one added to an included file later', async () => {
    const dir = makeRepo();
    const id = vault(dir);
    const marker = path.join(tmpRoot, `marker${n++}`);
    const touch = `touch '${marker}'; cat`;
    write(dir, '.gitattributes', '*.md filter=wt\n*.txt filter=late\n');
    write(dir, 'b.txt', 'text\n');
    sh(dir, 'add', '.gitattributes', 'b.txt');
    sh(dir, 'commit', '-q', '-m', 'attrs');
    sh(dir, 'config', 'extensions.worktreeConfig', 'true');
    sh(dir, 'config', '--worktree', 'filter.wt.clean', touch);
    const inc = path.join(tmpRoot, `included${n++}.cfg`);
    fs.writeFileSync(inc, '');
    sh(dir, 'config', 'include.path', inc);
    write(dir, 'a.md', 'one\nchanged\nthree\n');
    await svc.status(id);
    expect(fs.existsSync(marker)).toBe(false);
    // The included file changes without touching .git/config, so a cached list would miss it.
    fs.writeFileSync(inc, `[filter "late"]\n\tclean = ${touch}\n`);
    write(dir, 'b.txt', 'text changed\n');
    await svc.status(id);
    await svc.diff(id, { kind: 'worktree' });
    expect(fs.existsSync(marker)).toBe(false);
  });

  it('rejects a filter name that cannot be overridden safely', async () => {
    const dir = makeRepo();
    const id = vault(dir);
    fs.appendFileSync(path.join(dir, '.git', 'config'), '[filter "a=b"]\n\tclean = cat\n');
    expect(await code(svc.status(id))).toBe('FAILED');
  });

  it('cuts a large diff at a file boundary', async () => {
    const dir = makeRepo();
    const id = vault(dir);
    const line = 'x'.repeat(1000) + '\n';
    for (let i = 0; i < 10; i++) write(dir, `big${i}.md`, line.repeat(1000));
    sh(dir, 'add', '-A');
    const d = await svc.diff(id, { kind: 'staged' });
    expect(d.truncated).toBe(true);
    expect(d.patch.length).toBeLessThanOrEqual(8 * 1024 * 1024);
    const files = d.patch.split('\ndiff --git ').length;
    expect(files).toBeGreaterThanOrEqual(7);
    expect(files).toBeLessThan(10);
    expect(d.patch.endsWith('\n')).toBe(true);
  });

  it('serializes writes and coalesces concurrent status reads', async () => {
    const dir = makeRepo();
    const id = vault(dir);
    for (let i = 0; i < 20; i++) write(dir, `f${i}.md`, `${i}\n`);
    await Promise.all(Array.from({ length: 20 }, (_, i) => svc.stage(id, [`f${i}.md`])));
    const [a, b] = await Promise.all([svc.status(id), svc.status(id)]);
    expect(a).toBe(b);
    expect(a.files.filter((f) => f.index === 'A')).toHaveLength(20);
  });

  it('retries a write when index.lock is briefly held', async () => {
    const dir = makeRepo();
    const id = vault(dir);
    write(dir, 'a.md', 'locked\n');
    const lock = path.join(dir, '.git', 'index.lock');
    fs.writeFileSync(lock, '');
    setTimeout(() => fs.rmSync(lock), 300);
    await svc.stage(id, ['a.md']);
    expect(await svc.showFile(id, '', 'a.md')).toBe('locked\n');
    fs.writeFileSync(lock, '');
    expect(await code(svc.stage(id, ['a.md']))).toBe('LOCKED');
    fs.rmSync(lock);
  });

  it('refuses writes while Sync journals a working-tree update', async () => {
    const dir = makeRepo();
    const id = vault(dir);
    fs.mkdirSync(path.join(dir, '.git', 'tessera-sync'));
    fs.writeFileSync(path.join(dir, '.git', 'tessera-sync', 'config.json'), '{}');
    fs.writeFileSync(path.join(dir, '.git', 'tessera-sync', 'journal.json'), '{}');
    expect(await code(svc.stageAll(id))).toBe('LOCKED');
    expect((await svc.status(id)).branch).toBe('main');
  });

  // FSEvents streams fail with EMFILE inside the macOS Seatbelt sandbox, as in fs_electron_ops.test.ts.
  it.skipIf(process.env.TESSERA_SANDBOX === '1')('emits a debounced change event for an outside commit', async () => {
    const dir = makeRepo();
    const id = vault(dir);
    let events = 0;
    const stop = await svc.watch(id, () => events++);
    // FSEvents can still deliver the setup commit's writes after the watch starts.
    await new Promise((r) => setTimeout(r, 800));
    events = 0;
    await svc.status(id);
    await svc.diff(id, { kind: 'worktree' });
    await new Promise((r) => setTimeout(r, 500));
    expect(events).toBe(0);
    write(dir, 'b.md', 'b\n');
    sh(dir, 'add', '-A');
    sh(dir, 'commit', '-q', '-m', 'outside');
    const end = Date.now() + 5000;
    while (events === 0 && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
    expect(events).toBeGreaterThanOrEqual(1);
    expect(events).toBeLessThanOrEqual(2);
    stop();
  }, 15_000);
});

describe.skipIf(!found)('git backend timings', () => {
  let dir: string;
  let id: string;
  beforeAll(() => {
    dir = makeRepo();
    id = vault(dir);
  });
  it('reads status of a modest repository quickly after the first call', async () => {
    for (let i = 0; i < 500; i++) write(dir, `n/${i}.md`, `note ${i}\n`);
    sh(dir, 'add', '-A');
    sh(dir, 'commit', '-q', '-m', 'many');
    await svc.status(id);
    const t = performance.now();
    await svc.status(id);
    expect(performance.now() - t).toBeLessThan(budgetMs(1000));
  });
});
