import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { GitError } from '../../electron/git/errors';
import { gitVersionOlderThan, GitService } from '../../electron/git/service';
import { GIT_METHODS, GIT_REFUSED_METHODS, isGitMethod } from '../../electron/remote/protocol';
import type { RemoteConnection } from '../../electron/remote/connection';
import { buildServerBundle, connect, makeHome, sleep, tempDir, until } from './remote_testkit';

const conns: RemoteConnection[] = [];
afterEach(() => {
  for (const c of conns.splice(0)) c.close();
});
beforeAll(async () => {
  await buildServerBundle();
});

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, stdio: 'ignore' });

describe('worktree writes', () => {
  it('are refused by the server with ENOTSUP while the list stays available', async () => {
    const root = tempDir('tessera-review-wt-');
    git(root, 'init', '-q');
    const c = await connect(root, makeHome());
    conns.push(c);
    for (const m of GIT_REFUSED_METHODS) {
      expect(isGitMethod(m)).toBe(false);
      await expect(c.git(m, [{ path: '/tmp/anywhere' }])).rejects.toMatchObject({ code: 'ENOTSUP' });
    }
    expect(GIT_METHODS).toContain('worktrees');
    expect(Array.isArray(await c.git('worktrees'))).toBe(true);
    expect(fs.existsSync('/tmp/anywhere')).toBe(false);
  });
});

describe('git change events without a recursive watch', () => {
  it('fire after a commit made behind the server and after an edit of a tracked file', async () => {
    const root = tempDir('tessera-review-gitwatch-');
    git(root, 'init', '-q');
    fs.writeFileSync(path.join(root, 'a.md'), 'a');
    git(root, 'add', 'a.md');
    git(root, 'commit', '-q', '-m', 'one');
    const c = await connect(root, makeHome(), { session: { reconcileMs: 60_000, watchStrategy: 'folders', gitPollMs: 100 } });
    conns.push(c);
    let n = 0;
    c.onGitChange(() => n++);
    c.onFsEvents(() => {});
    await sleep(300);
    const before = n;
    git(root, 'commit', '-q', '--allow-empty', '-m', 'two');
    await until(() => n > before, 4000, 'git event after commit');
    const mid = n;
    await sleep(500);
    fs.writeFileSync(path.join(root, 'a.md'), 'changed');
    await until(() => n > mid, 4000, 'git event after a file edit');
  });
});

describe('the Git version check', () => {
  it('compares major and minor', () => {
    expect(gitVersionOlderThan('2.30.9')).toBe(true);
    expect(gitVersionOlderThan('1.9.0')).toBe(true);
    expect(gitVersionOlderThan('2.31.0')).toBe(false);
    expect(gitVersionOlderThan('2.39.3.windows.1')).toBe(false);
    expect(gitVersionOlderThan('3.0.0')).toBe(false);
  });

  it('reports a Git older than 2.31 as no Git, naming the required version', async () => {
    const dir = tempDir('tessera-review-oldgit-');
    const svc = new GitService({ vaultPath: () => dir, findGit: async () => ({ bin: '/usr/bin/git', version: '2.30.2' }) });
    expect(await svc.repoInfo('v')).toMatchObject({ gitAvailable: false, gitVersion: '2.30.2' });
    const err = await svc.status('v').catch((e) => e);
    expect(err).toBeInstanceOf(GitError);
    expect(err.code).toBe('NO_GIT');
    expect(err.message).toMatch(/2\.31/);
    expect(err.message).toMatch(/2\.30\.2/);
    svc.dispose();
  });
});

describe('the server log', () => {
  it('stays small and has no holes after it is truncated while the server runs', async () => {
    const home = makeHome({ TESSERA_SERVER_LOG_CAP: '300' });
    // Over the cap at start, so the old code opened the file for writing at an offset and then truncated it under that offset.
    fs.mkdirSync(path.join(home.state, 'tessera-server'), { recursive: true });
    fs.writeFileSync(path.join(home.state, 'tessera-server', 'server.log'), 'x'.repeat(2000));
    for (let i = 0; i < 3; i++) {
      const c = await connect(null, home);
      await c.serverInfo();
      c.close();
    }
    const log = path.join(home.state, 'tessera-server', 'server.log');
    await until(() => fs.existsSync(log), 2000, 'log');
    const data = fs.readFileSync(log);
    expect(data.length).toBeLessThanOrEqual(300 + 200);
    expect(data.includes(0)).toBe(false);
    expect(data.toString()).toMatch(/truncated/);
  });
});

describe('readStream and the caller signal', () => {
  function counted(): { signal: AbortSignal; live: () => number } {
    const ac = new AbortController();
    let live = 0;
    const add = ac.signal.addEventListener.bind(ac.signal);
    const remove = ac.signal.removeEventListener.bind(ac.signal);
    ac.signal.addEventListener = ((t: string, l: never, o: never) => (live++, add(t, l, o))) as never;
    ac.signal.removeEventListener = ((t: string, l: never, o: never) => (live--, remove(t, l, o))) as never;
    return { signal: ac.signal, live: () => live };
  }

  it('removes its abort listener when the stream ends or is canceled', async () => {
    const root = tempDir('tessera-review-rs-');
    fs.writeFileSync(path.join(root, 'a.bin'), Buffer.alloc(3 * 1024 * 1024, 1));
    const c = await connect(root, makeHome());
    conns.push(c);
    const a = counted();
    const r = await c.readStream('a.bin', { signal: a.signal });
    expect(a.live()).toBe(1);
    let n = 0;
    for await (const chunk of r.chunks) n += chunk.length;
    expect(n).toBe(3 * 1024 * 1024);
    expect(a.live()).toBe(0);
    const b = counted();
    const r2 = await c.readStream('a.bin', { signal: b.signal });
    r2.cancel();
    expect(b.live()).toBe(0);
    const d = counted();
    const r3 = await c.readStream('a.bin', { signal: d.signal });
    for await (const chunk of r3.chunks) {
      void chunk;
      break;
    }
    expect(d.live()).toBe(0);
  });
});
