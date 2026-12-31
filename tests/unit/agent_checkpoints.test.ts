// @vitest-environment node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Checkpoints, excludeLine } from '../../electron/agent/checkpoints';

const hasGit = (() => {
  try {
    execFileSync('git', ['--version']);
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!hasGit)('checkpoints', () => {
  let tmp: string;
  let root: string;
  let store: Checkpoints;
  const file = (rel: string) => path.join(root, rel);
  const put = (rel: string, data: string | Buffer) => {
    fs.mkdirSync(path.dirname(file(rel)), { recursive: true });
    fs.writeFileSync(file(rel), data);
  };
  const text = (rel: string) => fs.readFileSync(file(rel), 'utf8');
  const snap = async () => (await store.snapshot(root))!;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-cp-'));
    root = path.join(tmp, 'vault');
    fs.mkdirSync(root);
    store = new Checkpoints(path.join(tmp, 'data'), async () => 'git');
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('records, compares, reads and restores', async () => {
    put('keep.md', 'one\ntwo\n');
    put('gone.md', 'bye\n');
    put('sub/note ü.md', 'x\r\ny\r\n');
    put('pic.bin', Buffer.from([1, 0, 2]));
    put('big.dat', Buffer.alloc(5 * 1024 * 1024 + 1, 97));
    put('.trash/old.md', 'old');
    const before = await snap();
    expect(await snap()).toBe(before);

    put('keep.md', 'one\nTWO\nthree\n');
    fs.rmSync(file('gone.md'));
    put('new/added.md', 'hi\n');
    put('pic.bin', Buffer.from([3, 0, 4]));
    put('sub/note ü.md', 'changed');
    const after = await snap();
    expect(after).not.toBe(before);

    const changes = await store.changes(root, before, after);
    expect(changes.sort((a, b) => a.path.localeCompare(b.path))).toEqual([
      { path: 'gone.md', status: 'deleted', binary: false, added: 0, removed: 1 },
      { path: 'keep.md', status: 'modified', binary: false, added: 2, removed: 1 },
      { path: 'new/added.md', status: 'added', binary: false, added: 1, removed: 0 },
      { path: 'pic.bin', status: 'modified', binary: true, added: 0, removed: 0 },
      { path: 'sub/note ü.md', status: 'modified', binary: false, added: 1, removed: 2 },
    ]);

    expect(await store.read(root, before, 'keep.md')).toEqual({ text: 'one\ntwo\n' });
    expect(await store.read(root, before, 'pic.bin')).toEqual({ binary: true });
    expect(await store.read(root, before, 'big.dat')).toBeNull();
    expect(await store.read(root, before, '.trash/old.md')).toBeNull();
    expect(await store.read(root, before, 'new/added.md')).toBeNull();
    expect(await store.read(root, before, 'sub')).toBeNull();

    const paths = changes.map((c) => c.path);
    expect((await store.restore(root, before, paths)).sort()).toEqual([...paths].sort());
    expect(text('keep.md')).toBe('one\ntwo\n');
    expect(text('gone.md')).toBe('bye\n');
    expect(text('sub/note ü.md')).toBe('x\r\ny\r\n');
    expect([...fs.readFileSync(file('pic.bin'))]).toEqual([1, 0, 2]);
    expect(fs.existsSync(file('new/added.md'))).toBe(false);
    expect(await store.restore(root, before, paths)).toEqual([]);
  });

  it('does not treat a file crossing the size limit or an ignore rule as added or deleted', async () => {
    put('grows.md', 'small');
    put('shrinks.dat', Buffer.alloc(5 * 1024 * 1024 + 1, 97));
    put('.gitignore', 'secret.txt\nbuild/\n');
    put('secret.txt', 's');
    put('build/out.txt', 'o');
    const before = await snap();
    put('grows.md', Buffer.alloc(5 * 1024 * 1024 + 1, 98));
    put('shrinks.dat', 'now small');
    put('.gitignore', '');
    const after = await snap();
    expect((await store.changes(root, before, after)).map((c) => c.path)).toEqual(['.gitignore']);
    expect(await store.restore(root, before, ['shrinks.dat', 'secret.txt', 'build/out.txt'])).toEqual([]);
    expect(text('shrinks.dat')).toBe('now small');
    expect(text('secret.txt')).toBe('s');
    expect(await store.read(root, after, 'grows.md')).toBeNull();
  });

  it('refuses paths that leave the vault or enter .git, before changing anything', async () => {
    put('a.md', 'a');
    put('.git/config', 'mine');
    const id = await snap();
    put('a.md', 'b');
    fs.writeFileSync(path.join(tmp, 'x'), 'outside');
    fs.symlinkSync(tmp, file('out'));
    fs.symlinkSync(file('.git'), file('dotgit'));
    for (const bad of ['../x', '.git/config', 'sub/.GIT/config', '/etc/hosts', 'out/x', 'dotgit/config', 'a\\b']) {
      await expect(store.restore(root, id, ['a.md', bad]), bad).rejects.toThrow();
    }
    expect(text('a.md')).toBe('b');
    expect(text('.git/config')).toBe('mine');
    expect(fs.readFileSync(path.join(tmp, 'x'), 'utf8')).toBe('outside');
  });

  it('replaces a link put where a file was without writing through it', async () => {
    put('a.md', 'a');
    put('b.md', 'b');
    const id = await snap();
    fs.rmSync(file('a.md'));
    fs.symlinkSync(file('b.md'), file('a.md'));
    expect(await store.restore(root, id, ['a.md'])).toEqual(['a.md']);
    expect(fs.lstatSync(file('a.md')).isSymbolicLink()).toBe(false);
    expect([text('a.md'), text('b.md')]).toEqual(['a', 'b']);
  });

  it("leaves the vault's own repository alone and honors its .gitignore", async () => {
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd: root }).toString();
    git('init', '-q');
    put('.gitignore', 'ignored.md\n');
    put('.gitattributes', '* text eol=crlf\n');
    put('tracked.md', 'v1\n');
    git('add', 'tracked.md', '.gitignore');
    git('commit', '-qm', 'first');
    put('tracked.md', 'v2\n');
    put('ignored.md', 'no');
    const state = () => [git('status', '--porcelain'), git('rev-parse', 'HEAD'), git('for-each-ref'), fs.readFileSync(file('.git/index')).toString('hex')];
    const before = state();
    const id = await snap();
    expect(await store.read(root, id, 'ignored.md')).toBeNull();
    expect(await store.read(root, id, 'tracked.md')).toEqual({ text: 'v2\n' });
    put('tracked.md', 'v3\n');
    await store.restore(root, id, ['tracked.md']);
    expect(text('tracked.md')).toBe('v2\n');
    expect(state()).toEqual(before);
  });

  it('leaves nested repositories out without failing', async () => {
    put('a.md', 'a');
    fs.mkdirSync(file('proj'));
    execFileSync('git', ['init', '-q'], { cwd: file('proj') });
    put('proj/readme.md', 'r');
    const before = await snap();
    expect(await store.read(root, before, 'proj/readme.md')).toBeNull();
    fs.rmSync(file('proj/.git'), { recursive: true });
    const after = await snap();
    expect(await store.changes(root, before, after)).toEqual([]);
  });

  it('recovers from a lock left by a killed run', async () => {
    put('a.md', 'a');
    await snap();
    const [dir] = fs.readdirSync(path.join(tmp, 'data'));
    fs.writeFileSync(path.join(tmp, 'data', dir, 'index.lock'), '');
    put('a.md', 'b');
    await expect(snap()).resolves.toMatch(/^[0-9a-f]{40,64}$/);
  });

  it('without git gives no snapshot and rejects the rest', async () => {
    const none = new Checkpoints(path.join(tmp, 'data'), async () => null);
    expect(await none.snapshot(root)).toBeNull();
    const id = 'a'.repeat(40);
    await expect(none.changes(root, id, id)).rejects.toThrow('Git');
    await expect(none.read(root, id, 'a')).rejects.toThrow('Git');
    await expect(none.restore(root, id, ['a'])).rejects.toThrow('Git');
  });

  it('escapes exclude lines', () => {
    expect(excludeLine('a[1]*?.md  ')).toBe('/a\\[1\\]\\*\\?.md\\ \\ ');
  });
});
