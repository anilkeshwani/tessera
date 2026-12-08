import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FsEvent } from '../../src/core/fs/VaultFS';
import type { RemoteConnection } from '../../electron/remote/connection';
import { Method, type WatchStatusInfo } from '../../electron/remote/protocol';
import { findGit } from '../../electron/git/runner';
import { buildServerBundle, connect, makeHome, sleep, tempDir, until, type Home } from './remote_testkit';

const sha = (s: string | Buffer) => crypto.createHash('sha256').update(s).digest('hex');

let home: Home;
let vault: string;
const open: RemoteConnection[] = [];
beforeAll(async () => {
  await buildServerBundle();
});
afterEach(() => {
  for (const c of open.splice(0)) c.close();
});

async function vaultConn(extra: Parameters<typeof connect>[2] = {}): Promise<RemoteConnection> {
  home = makeHome();
  vault = tempDir('tessera-vault-');
  const c = await connect(vault, home, extra);
  open.push(c);
  return c;
}

describe('remote server over loopback', () => {
  it('browse mode lists folders and refuses vault methods', async () => {
    home = makeHome();
    fs.mkdirSync(path.join(home.home, 'notes'));
    fs.mkdirSync(path.join(home.home, 'b-folder'));
    fs.mkdirSync(path.join(home.home, '.hidden'));
    fs.writeFileSync(path.join(home.home, 'file.txt'), 'x');
    const c = await connect(null, home);
    open.push(c);
    expect(c.serverHello?.mode).toBe('browse');
    const top = await c.listDirs('');
    expect(top.path).toBe(home.home);
    expect(top.dirs).toEqual(['b-folder', 'notes', 'state'].filter((d) => fs.existsSync(path.join(home.home, d))));
    expect(top.parent).toBe(path.dirname(home.home));
    expect((await c.listDirs('/')).parent).toBeNull();
    await expect(c.stat('a.md')).rejects.toMatchObject({ code: 'EACCES' });
    await expect(c.listDirs('relative/path')).rejects.toMatchObject({ code: 'EINVAL' });
    const info = await c.serverInfo();
    expect(info).toMatchObject({ mode: 'browse', root: null, protocol: 1, node: process.version });
  });

  it('serves every fs method in vault mode and refuses host.listDirs', async () => {
    const c = await vaultConn();
    expect(c.serverHello).toMatchObject({ mode: 'vault', root: vault });
    await expect(c.listDirs('')).rejects.toMatchObject({ code: 'EACCES' });

    const w = await c.write('notes/a.md', 'hello');
    expect(w.stat).toMatchObject({ type: 'file', size: 5 });
    expect(w.hash).toBe(sha('hello'));
    expect(fs.readFileSync(path.join(vault, 'notes/a.md'), 'utf8')).toBe('hello');
    expect(await c.stat('notes/a.md')).toEqual(w.stat);
    expect(await c.stat('missing.md')).toBeNull();
    const r = await c.readText('notes/a.md');
    expect(r).toEqual({ text: 'hello', stat: w.stat });
    await c.write('notes/b.md', 'b'.repeat(5000));
    expect((await c.readTextMany(['notes/a.md', 'nope.md', 'notes/b.md'])).map((x) => x?.text.length ?? null)).toEqual([5, null, 5000]);
    await c.mkdir('empty/inner');
    await c.write('.tessera/config.json', '{}');
    expect((await c.listAll()).map((e) => e.path).sort()).toEqual(['empty', 'empty/inner', 'notes', 'notes/a.md', 'notes/b.md']);
    expect((await c.list('')).map((e) => e.path).sort()).toEqual(['.tessera', 'empty', 'notes']);
    await c.rename('notes/a.md', 'notes/c.md');
    await expect(c.rename('notes/b.md', 'notes/c.md')).rejects.toMatchObject({ code: 'EEXIST' });
    await expect(c.readText('notes/a.md')).rejects.toMatchObject({ code: 'ENOENT' });
    await c.remove('notes/c.md');
    expect(fs.existsSync(path.join(vault, 'notes/c.md'))).toBe(false);
    const bin = crypto.randomBytes(3 * 1024 * 1024 + 5);
    await c.write('media/video.mp4', bin);
    expect(Buffer.from(await c.readBinary('media/video.mp4')).equals(bin)).toBe(true);
    const many = Array.from({ length: 300 }, (_, i) => `bulk/n${i}.md`);
    await Promise.all(many.map((p) => c.write(p, `# ${p}\n`)));
    expect((await c.listAll()).filter((e) => e.path.startsWith('bulk/')).length).toBe(300);
  });

  it('reads byte ranges with inclusive ends and the stat of the open file', async () => {
    const c = await vaultConn();
    const data = crypto.randomBytes(700 * 1024);
    fs.writeFileSync(path.join(vault, 'clip.mp3'), data);
    const collect = async (s: AsyncIterable<Uint8Array>) => Buffer.concat([...(await (async () => { const parts: Buffer[] = []; for await (const c2 of s) parts.push(Buffer.from(c2)); return parts; })())]);
    const whole = await c.readStream('clip.mp3');
    expect(whole).toMatchObject({ size: data.length, start: 0, end: data.length - 1 });
    expect(whole.stat.size).toBe(data.length);
    expect((await collect(whole.chunks)).equals(data)).toBe(true);
    const mid = await c.readStream('clip.mp3', { start: 1000, end: 1999 });
    expect(mid).toMatchObject({ start: 1000, end: 1999 });
    expect((await collect(mid.chunks)).equals(data.subarray(1000, 2000))).toBe(true);
    const tail = await c.readStream('clip.mp3', { start: data.length - 10, end: data.length + 100 });
    expect((await collect(tail.chunks)).equals(data.subarray(data.length - 10))).toBe(true);
    const past = await c.readStream('clip.mp3', { start: data.length + 5 });
    expect(past.end).toBe(past.start - 1);
    expect((await collect(past.chunks)).length).toBe(0);
    const early = await c.readStream('clip.mp3');
    for await (const _ of early.chunks) break;
    expect(await c.stat('clip.mp3')).not.toBeNull();
    await expect(c.readStream('notes')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('checks writes against what the editor loaded (ifMatch with hash)', async () => {
    const c = await vaultConn();
    const file = path.join(vault, 'n.md');
    const first = await c.write('n.md', 'version one');
    const loaded = { ...first.stat, hash: first.hash };
    // Touched but unchanged: stat differs, bytes hash to what the editor loaded.
    fs.utimesSync(file, new Date(), new Date(Date.now() + 5000));
    const touched = await c.write('n.md', 'version two', { ifMatch: loaded });
    expect(fs.readFileSync(file, 'utf8')).toBe('version two');
    // Same size, different content and a different mtime: the hash differs, so it conflicts.
    fs.writeFileSync(file, 'version 2!!');
    fs.utimesSync(file, new Date(), new Date(touched.stat.mtime + 7000));
    await expect(c.write('n.md', 'mine', { ifMatch: { ...touched.stat, hash: touched.hash } })).rejects.toMatchObject({ code: 'ECONFLICT' });
    expect(fs.readFileSync(file, 'utf8')).toBe('version 2!!');
    // Without a hash, a stat mismatch whose bytes differ also conflicts.
    await expect(c.write('n.md', 'mine', { ifMatch: { mtime: 1, size: 1 } })).rejects.toMatchObject({ code: 'ECONFLICT' });
    // A missing file conflicts.
    await expect(c.write('gone.md', 'x', { ifMatch: { mtime: 1, size: 1 } })).rejects.toMatchObject({ code: 'ECONFLICT' });
    // A retried identical write succeeds without writing.
    const st = fs.statSync(file);
    const again = await c.write('n.md', 'version 2!!', { ifMatch: { mtime: 1, size: 1 } });
    expect(again.hash).toBe(sha('version 2!!'));
    expect(fs.statSync(file).ino).toBe(st.ino);
    const plain = await c.write('n.md', 'version 2!!');
    expect(fs.statSync(file).ino).toBe(st.ino);
    expect(plain.stat.mtime).toBe(Math.round(st.mtimeMs));
  });

  it('checks a hash-only expectation whatever the stat, and absent as an exclusive create', async () => {
    const c = await vaultConn();
    const file = path.join(vault, 'n.md');
    fs.writeFileSync(file, 'base text');
    // Same size and the same mtime as the base, different bytes: a stat check would pass, the hash does not.
    const st = fs.statSync(file);
    fs.writeFileSync(file, 'BASE TEXT');
    fs.utimesSync(file, st.atime, st.mtime);
    await expect(c.write('n.md', 'mine', { ifMatch: { hash: sha('base text') } })).rejects.toMatchObject({ code: 'ECONFLICT' });
    expect(fs.readFileSync(file, 'utf8')).toBe('BASE TEXT');
    await c.write('n.md', 'mine', { ifMatch: { hash: sha('BASE TEXT') } });
    expect(fs.readFileSync(file, 'utf8')).toBe('mine');
    // Bytes the file already holds pass whatever the expectation, so a retry after a lost reply is safe.
    const ino = fs.statSync(file).ino;
    await c.write('n.md', 'mine', { ifMatch: { hash: sha('long gone') } });
    expect(fs.statSync(file).ino).toBe(ino);
    await expect(c.write('missing.md', 'x', { ifMatch: { hash: sha('') } })).rejects.toMatchObject({ code: 'ECONFLICT' });
    expect(fs.existsSync(path.join(vault, 'missing.md'))).toBe(false);

    await expect(c.write('n.md', 'other', { ifMatch: { absent: true } })).rejects.toMatchObject({ code: 'ECONFLICT' });
    expect(fs.readFileSync(file, 'utf8')).toBe('mine');
    await c.write('n.md', 'mine', { ifMatch: { absent: true } });
    const created = await c.write('sub/new.md', 'created', { ifMatch: { absent: true } });
    expect(created.hash).toBe(sha('created'));
    expect(fs.readFileSync(path.join(vault, 'sub/new.md'), 'utf8')).toBe('created');
    expect(fs.readdirSync(path.join(vault, 'sub'))).toEqual(['new.md']);
    await expect(c.write('sub', 'x', { ifMatch: { absent: true } })).rejects.toMatchObject({ code: 'ECONFLICT' });
    await expect(c.call(Method.Write, { path: 'n.md', ifMatch: { absent: false } }, { payload: Buffer.from('x') })).rejects.toMatchObject({ code: 'EINVAL' });
    await expect(c.call(Method.Write, { path: 'n.md', ifMatch: { hash: 'zz' } }, { payload: Buffer.from('x') })).rejects.toMatchObject({ code: 'EINVAL' });
  });

  it('matches the hash of the text a read returned for BOM, CRLF and invalid UTF-8 files', async () => {
    const c = await vaultConn();
    const files: Record<string, Buffer> = {
      'bom.md': Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('# Title\n\nBody\n')]),
      'crlf.md': Buffer.from('# Title\r\n\r\nBody\r\n'),
      'bad.md': Buffer.concat([Buffer.from('caf'), Buffer.from([0xe9]), Buffer.from(' au lait\n')]),
    };
    for (const [name, bytes] of Object.entries(files)) fs.writeFileSync(path.join(vault, name), bytes);
    for (const [name, bytes] of Object.entries(files)) {
      const { text } = await c.readText(name);
      // The renderer hashes the UTF-8 encoding of the string it got; for valid files that is the file.
      if (name !== 'bad.md') expect(sha(Buffer.from(text, 'utf8'))).toBe(sha(bytes));
      await c.write(name, `${text}edited\n`, { ifMatch: { hash: sha(Buffer.from(text, 'utf8')) } });
      expect(fs.readFileSync(path.join(vault, name), 'utf8')).toBe(`${text}edited\n`);
    }
    // The decoded-text match still refuses a real change.
    fs.writeFileSync(path.join(vault, 'bad2.md'), Buffer.from([0x61, 0xff, 0x62]));
    const { text } = await c.readText('bad2.md');
    fs.writeFileSync(path.join(vault, 'bad2.md'), Buffer.from([0x61, 0xfe, 0x63]));
    await expect(c.write('bad2.md', 'x', { ifMatch: { hash: sha(Buffer.from(text, 'utf8')) } })).rejects.toMatchObject({ code: 'ECONFLICT' });
  });

  it('confines every path to the vault', async () => {
    const c = await vaultConn();
    const outside = tempDir('tessera-outside-');
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'secret');
    fs.symlinkSync(outside, path.join(vault, 'link'));
    fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(vault, 'secret-link.md'));
    for (const p of ['../x.md', 'a/../../x.md', '..']) {
      await expect(c.readText(p)).rejects.toMatchObject({ code: 'EACCES' });
      await expect(c.write(p, 'x')).rejects.toMatchObject({ code: 'EACCES' });
    }
    for (const p of [path.join(outside, 'secret.txt'), '/etc/hosts', '\\server\\share']) {
      await expect(c.readText(p)).rejects.toMatchObject({ code: 'EINVAL' });
      await expect(c.stat(p)).rejects.toMatchObject({ code: 'EINVAL' });
      await expect(c.write(p, 'x')).rejects.toMatchObject({ code: 'EINVAL' });
    }
    await expect(c.readText('a\0b.md')).rejects.toMatchObject({ code: 'EINVAL' });
    await expect(c.readText('link/secret.txt')).rejects.toMatchObject({ code: 'EACCES' });
    await expect(c.readText('secret-link.md')).rejects.toMatchObject({ code: 'EACCES' });
    await expect(c.write('link/new.md', 'x')).rejects.toMatchObject({ code: 'EACCES' });
    await expect(c.readStream('secret-link.md')).rejects.toMatchObject({ code: 'EACCES' });
    await expect(c.rename('secret-link.md', '../moved.md')).rejects.toMatchObject({ code: 'EACCES' });
    await expect(c.call(Method.ReadTextMany, { paths: ['/etc/hosts'] })).rejects.toMatchObject({ code: 'EINVAL' });
    expect(fs.existsSync(path.join(outside, 'new.md'))).toBe(false);
    expect(fs.readFileSync(path.join(outside, 'secret.txt'), 'utf8')).toBe('secret');
  });

  it('fails to open a missing vault folder with a vault error', async () => {
    home = makeHome();
    await expect(connect(path.join(tempDir('tessera-x-'), 'missing'), home)).rejects.toMatchObject({ kind: 'vault' });
  });

  it('reports create, modify, delete and atomic-rename saves once each', async () => {
    const c = await vaultConn({ session: { reconcileMs: 150 } });
    fs.writeFileSync(path.join(vault, 'existing.md'), 'old');
    await sleep(20);
    const events: FsEvent[] = [];
    const statuses: WatchStatusInfo[] = [];
    c.onWatchStatus((s) => statuses.push(s));
    c.onFsEvents((evs) => events.push(...evs));
    await until(() => statuses.length > 0, 5000, 'watch status');
    const has = (type: string, p: string) => events.some((e) => e.type === type && e.path === p);
    fs.writeFileSync(path.join(vault, 'created.md'), 'new');
    await until(() => has('create', 'created.md'), 5000, 'create');
    fs.writeFileSync(path.join(vault, 'existing.md'), 'changed content');
    await until(() => has('modify', 'existing.md'), 5000, 'modify');
    fs.writeFileSync(path.join(vault, '.existing.md.tmp'), 'atomic save');
    fs.renameSync(path.join(vault, '.existing.md.tmp'), path.join(vault, 'existing.md'));
    await until(() => events.filter((e) => e.path === 'existing.md' && e.type === 'modify').length >= 2, 5000, 'atomic save');
    fs.unlinkSync(path.join(vault, 'created.md'));
    await until(() => has('delete', 'created.md'), 5000, 'delete');
    await c.rescan();
    await sleep(400);
    expect(events.filter((e) => e.path === 'created.md' && e.type === 'create')).toHaveLength(1);
    expect(events.filter((e) => e.path === 'created.md' && e.type === 'delete')).toHaveLength(1);
    expect(events.filter((e) => e.path === 'existing.md')).toHaveLength(2);
    expect(events.some((e) => e.path.startsWith('.existing'))).toBe(false);
    expect(['ok', 'degraded']).toContain(statuses[statuses.length - 1].state);
  });

  it('starts watches that were subscribed before open', async () => {
    home = makeHome();
    vault = tempDir('tessera-vault-');
    const { RemoteConnection } = await import('../../electron/remote/connection');
    const { localSpawn, nodePath } = await import('./remote_testkit');
    const c = new RemoteConnection({ host: 'loopback', root: vault, bundlePath: await buildServerBundle(), appVersion: 'test', nodePath, spawn: localSpawn({ env: home.env }), session: { reconcileMs: 60_000, watcher: false } });
    open.push(c);
    const events: FsEvent[] = [];
    c.onFsEvents((evs) => events.push(...evs));
    await c.open();
    expect((await c.serverInfo()).watch.state).toBe('degraded');
    fs.writeFileSync(path.join(vault, 'early.md'), 'x');
    await c.rescan();
    expect(events.map((e) => e.path)).toEqual(['early.md']);
  });

  it('delivers changes through reconcile scans with the watcher disabled', async () => {
    const c = await vaultConn({ session: { reconcileMs: 60_000, watcher: false } });
    const events: FsEvent[] = [];
    const statuses: WatchStatusInfo[] = [];
    c.onWatchStatus((s) => statuses.push(s));
    c.onFsEvents((evs) => events.push(...evs));
    await until(() => statuses.length > 0, 5000, 'watch status');
    expect(statuses[0]).toMatchObject({ state: 'degraded' });
    expect((await c.serverInfo()).watch.state).toBe('degraded');
    fs.writeFileSync(path.join(vault, 'polled.md'), 'x');
    await c.rescan();
    expect(events).toEqual([expect.objectContaining({ type: 'create', path: 'polled.md' })]);
    await c.rescan();
    expect(events).toHaveLength(1);
    fs.rmSync(path.join(vault, 'polled.md'));
    await c.rescan();
    expect(events[1]).toEqual({ type: 'delete', path: 'polled.md' });
  });
});

/** The macOS sandbox some runs use blocks FSEvents; tests that need real watch events check first. */
async function watchWorks(): Promise<boolean> {
  const dir = tempDir('tessera-probe-');
  let seen = false;
  try {
    const w = fs.watch(dir, { recursive: true }, () => (seen = true));
    w.on('error', () => {});
    await sleep(50);
    fs.writeFileSync(path.join(dir, 'x'), 'x');
    await sleep(300);
    w.close();
  } catch {
    return false;
  }
  return seen;
}
const canWatch = await watchWorks();

const git = await findGit();
const gitHome = git ? tempDir('tessera-gitcfg-') : '';
if (git) fs.writeFileSync(path.join(gitHome, 'gitconfig'), '[user]\n\tname = Test\n\temail = test@example.invalid\n[commit]\n\tgpgsign = false\n[init]\n\tdefaultBranch = main\n');

describe.skipIf(!git)('remote git over loopback', () => {
  afterAll(() => fs.rmSync(gitHome, { recursive: true, force: true }));
  const gitEnv = () => ({ GIT_CONFIG_GLOBAL: path.join(gitHome, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' });

  it('runs init, status, stage, commit and log, and reports Git errors as GitErrorInfo', async () => {
    home = makeHome(gitEnv());
    vault = tempDir('tessera-gitvault-');
    const c = await connect(vault, home);
    open.push(c);
    let changes = 0;
    c.onGitChange(() => changes++);
    await expect(c.git('status')).rejects.toThrow(/"code":"NO_REPO"/);
    const info = await c.git<{ root: string; gitAvailable: boolean }>('init');
    expect(info).toMatchObject({ gitAvailable: true, root: vault });
    fs.writeFileSync(path.join(vault, 'a.md'), 'one\n');
    const st = await c.git<{ files: { path: string; untracked: boolean }[] }>('status');
    expect(st.files).toEqual([expect.objectContaining({ path: 'a.md', untracked: true })]);
    await c.git('stage', [['a.md']]);
    const { hash } = await c.git<{ hash: string }>('commit', [{ message: 'first' }]);
    expect(hash).toMatch(/^[0-9a-f]{40}$/);
    const log = await c.git<{ subject: string }[]>('log', [{ limit: 5 }]);
    expect(log.map((l) => l.subject)).toEqual(['first']);
    let err: Error | null = null;
    await c.git('commit', [{ message: 'empty' }]).catch((e) => (err = e));
    expect(JSON.parse(err!.message)).toMatchObject({ code: 'NOTHING_TO_COMMIT' });
    await expect(c.call(Method.GitCall, { method: 'onChange', args: [] })).rejects.toMatchObject({ code: 'EINVAL' });
    await expect(c.call(Method.GitCall, { method: 'constructor', args: [] })).rejects.toMatchObject({ code: 'EINVAL' });
    expect(execFileSync(git!.bin, ['log', '--format=%s'], { cwd: vault, encoding: 'utf8' }).trim()).toBe('first');
    // Subscribed before init: the server starts the watch once the repository exists.
    if (canWatch) {
      const before = changes;
      execFileSync(git!.bin, ['commit', '-q', '--allow-empty', '-m', 'from a terminal'], { cwd: vault, env: { ...process.env, ...gitEnv() } });
      await until(() => changes > before, 5000, 'git change event');
    }
  });

  it('cancels a hanging fetch', async () => {
    home = makeHome(gitEnv());
    vault = tempDir('tessera-gitvault-');
    const upstream = tempDir('tessera-upstream-');
    const env = { ...process.env, ...gitEnv() };
    execFileSync(git!.bin, ['init', '-q', '--bare', upstream], { env });
    execFileSync(git!.bin, ['init', '-q', vault], { env });
    execFileSync(git!.bin, ['remote', 'add', 'origin', upstream], { cwd: vault, env });
    // The upload pack never answers, so the fetch hangs until it is killed. It records the pid of
    // the git process that started it, and its own, so the test can check the first is gone.
    const pids = path.join(upstream, 'pids');
    execFileSync(git!.bin, ['config', 'remote.origin.uploadpack', `echo $PPID $$ > ${pids}; sleep 30; git-upload-pack`], { cwd: vault, env });
    const c = await connect(vault, home);
    open.push(c);
    const ac = new AbortController();
    const started = Date.now();
    const p = c.git('fetch', [{ remote: 'origin' }], { signal: ac.signal });
    await until(() => fs.existsSync(pids) && fs.readFileSync(pids, 'utf8').trim().split(' ').length === 2, 5000, 'upload pack started');
    const [gitPid, shellPid] = fs.readFileSync(pids, 'utf8').trim().split(' ').map(Number);
    const alive = (pid: number) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    expect(alive(gitPid)).toBe(true);
    ac.abort();
    await expect(p).rejects.toMatchObject({ code: 'ECANCELED' });
    expect(Date.now() - started).toBeLessThan(5000);
    await until(() => !alive(gitPid), 3000, 'git child terminated by the server');
    expect((await c.serverInfo()).mode).toBe('vault');
    // The orphaned upload-pack shell is the test's own leftover.
    if (alive(shellPid)) process.kill(shellPid, 'SIGKILL');
  });
});
