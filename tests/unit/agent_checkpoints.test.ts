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

  it('takes the snapshots of several agents one after the other', async () => {
    put('a.md', '1');
    const taken = await Promise.all(Array.from({ length: 5 }, snap));
    expect(new Set(taken).size).toBe(1);
    put('a.md', '2');
    const [before, after] = await Promise.all([snap(), store.restore(root, taken[0], ['a.md']).then(snap)]);
    expect(await store.changes(root, taken[0], before)).toMatchObject([{ path: 'a.md', status: 'modified' }]);
    expect(await store.changes(root, taken[0], after)).toEqual([]);
  });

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
    expect(text('.trash/added.md')).toBe('hi\n');
    expect(await store.restore(root, before, paths)).toEqual([]);
  });

  it('does not treat a file leaving the size limit or an ignore rule as added', async () => {
    put('shrinks.dat', Buffer.alloc(5 * 1024 * 1024 + 1, 97));
    put('.gitignore', 'secret.txt\nbuild/\n');
    put('secret.txt', 's');
    put('build/out.txt', 'o');
    const before = await snap();
    put('shrinks.dat', 'now small');
    put('.gitignore', '');
    const after = await snap();
    expect((await store.changes(root, before, after)).map((c) => c.path)).toEqual(['.gitignore']);
    expect(await store.restore(root, before, ['shrinks.dat', 'secret.txt', 'build/out.txt'])).toEqual([]);
    expect(text('shrinks.dat')).toBe('now small');
    expect(text('secret.txt')).toBe('s');
  });

  it('shows and restores edits that a new ignore rule would hide', async () => {
    put('a.md', 'mine\n');
    put('sub/b.md', 'also mine\n');
    put('same.md', 'untouched\n');
    put('gone.md', 'bye\n');
    put('pic.md', 'text\n');
    const before = await snap();
    put('.gitignore', '*.md\n');
    put('a.md', 'rewritten\n');
    put('sub/b.md', 'rewritten\ntoo\n');
    put('pic.md', Buffer.from([1, 0, 2]));
    fs.rmSync(file('gone.md'));
    const after = await snap();
    const changes = await store.changes(root, before, after);
    expect(changes.sort((a, b) => a.path.localeCompare(b.path))).toEqual([
      { path: '.gitignore', status: 'added', binary: false, added: 1, removed: 0 },
      { path: 'a.md', status: 'modified', binary: false, added: 1, removed: 1 },
      { path: 'gone.md', status: 'deleted', binary: false, added: 0, removed: 1 },
      { path: 'pic.md', status: 'modified', binary: true, added: 0, removed: 0 },
      { path: 'sub/b.md', status: 'modified', binary: false, added: 2, removed: 1 },
    ]);
    await store.restore(root, before, changes.map((c) => c.path));
    expect([text('a.md'), text('sub/b.md'), text('gone.md'), text('pic.md')]).toEqual(['mine\n', 'also mine\n', 'bye\n', 'text\n']);
    expect(fs.existsSync(file('.gitignore'))).toBe(false);
  });

  it('shows and restores a tracked file that grew past the size limit', async () => {
    const original = Buffer.alloc(4 * 1024 * 1024, 97);
    put('grows.md', original);
    const before = await snap();
    put('grows.md', Buffer.alloc(6 * 1024 * 1024, 98));
    const after = await snap();
    expect(await store.read(root, after, 'grows.md')).toBeNull();
    expect(await store.changes(root, before, after)).toEqual([{ path: 'grows.md', status: 'modified', binary: true, added: 0, removed: 0 }]);
    expect(await store.restore(root, before, ['grows.md'])).toEqual(['grows.md']);
    expect(fs.readFileSync(file('grows.md')).equals(original)).toBe(true);
  });

  it('shows edits in a folder that became a nested repository', async () => {
    put('proj/a.md', 'mine\n');
    const before = await snap();
    execFileSync('git', ['init', '-q'], { cwd: file('proj') });
    put('proj/a.md', 'theirs\n');
    const after = await snap();
    expect(await store.changes(root, before, after)).toEqual([{ path: 'proj/a.md', status: 'modified', binary: false, added: 1, removed: 1 }]);
  });

  it('never changes a file that another name shares', async () => {
    put('a.md', 'a');
    put('run.sh', 'x');
    fs.chmodSync(file('run.sh'), 0o755);
    const id = await snap();
    const outside = (name: string, data: string) => {
      const p = path.join(tmp, name);
      fs.writeFileSync(p, data);
      fs.chmodSync(p, 0o644);
      fs.rmSync(file(name));
      fs.linkSync(p, file(name));
      return p;
    };
    const a = outside('a.md', 'outside');
    const run = outside('run.sh', 'x');
    expect((await store.restore(root, id, ['a.md', 'run.sh'])).sort()).toEqual(['a.md', 'run.sh']);
    expect([fs.readFileSync(a, 'utf8'), fs.statSync(a).mode & 0o777]).toEqual(['outside', 0o644]);
    expect(fs.statSync(run).mode & 0o777).toBe(0o644);
    expect(text('a.md')).toBe('a');
    expect(fs.statSync(file('run.sh')).mode & 0o100).toBe(0o100);
  });

  it('moves a file the checkpoint lacks to the trash under a free name', async () => {
    const id = await snap();
    put('.trash/n.md', 'older');
    put('n.md', 'one');
    expect(await store.restore(root, id, ['n.md'])).toEqual(['n.md']);
    put('sub/n.md', 'two');
    await store.restore(root, id, ['sub/n.md']);
    expect([text('.trash/n.md'), text('.trash/n 2.md'), text('.trash/n 3.md')]).toEqual(['older', 'one', 'two']);
    expect(fs.existsSync(file('n.md'))).toBe(false);
  });

  it.each(['.git/hooks', 'outside', 'folder', 'file'])('leaves a file in place when .trash is a link or a file (%s)', async (kind) => {
    fs.mkdirSync(file('.git/hooks'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'outside'));
    fs.mkdirSync(file('folder'));
    const id = await snap();
    if (kind === 'file') put('.trash', 'x');
    else fs.symlinkSync(kind === 'outside' ? path.join(tmp, kind) : file(kind), file('.trash'));
    put('pre-commit', 'run me');
    await expect(store.restore(root, id, ['pre-commit'])).rejects.toThrow(/could not be restored: pre-commit \(\.trash/);
    expect(text('pre-commit')).toBe('run me');
    for (const dir of [file('.git/hooks'), path.join(tmp, 'outside'), file('folder')]) expect(fs.readdirSync(dir)).toEqual([]);
  });

  /** Every object the shadow repository holds, reachable or not. */
  const stored = () => {
    const [dir] = fs.readdirSync(path.join(tmp, 'data'));
    const git = (...args: string[]) => execFileSync('git', [`--git-dir=${path.join(tmp, 'data', dir)}`, ...args], { maxBuffer: 1 << 26 }).toString();
    return git('cat-file', '--batch-all-objects', '--batch');
  };

  it('keeps no copy of excluded files, whatever .gitignore re-includes', async () => {
    put('.gitignore', '*\n!*/\n!*.md\n!*.age\n');
    put('a.md', 'public');
    put('Private/deep/s.md', 'SECRET-folder');
    put('one [1].md', 'SECRET-file');
    put('Café/s.md', 'SECRET-accent');
    put('.trash/t.md', 'SECRET-trash');
    put('sub/.trash/t.md', 'SECRET-nested');
    put('locked.age', 'ciphertext');
    const exclude = ['Private', 'one [1].md', 'Cafe\u0301'];
    const before = (await store.snapshot(root, exclude))!;
    expect(stored()).not.toContain('SECRET');
    expect(await store.read(root, before, 'locked.age')).toEqual({ text: 'ciphertext' });
    put('a.md', 'changed');
    put('Private/new.md', 'SECRET-new');
    const after = (await store.snapshot(root, exclude))!;
    expect(stored()).not.toContain('SECRET');
    expect((await store.changes(root, before, after)).map((c) => c.path)).toEqual(['a.md']);
    expect(await store.restore(root, before, ['Private/new.md', 'Private/deep/s.md', 'one [1].md'])).toEqual([]);
    expect(text('Private/new.md')).toBe('SECRET-new');
  });

  it('starts over when the excluded paths change', async () => {
    put('Private/s.md', 'SECRET');
    put('a.md', 'a');
    const before = await snap();
    expect(stored()).toContain('SECRET');
    const after = (await store.snapshot(root, ['Private']))!;
    expect(stored()).not.toContain('SECRET');
    const gone = 'This checkpoint is no longer available.';
    await expect(store.read(root, before, 'a.md')).rejects.toThrow(gone);
    await expect(store.changes(root, before, after)).rejects.toThrow(gone);
    await expect(store.changes(root, after, before)).rejects.toThrow(gone);
    await expect(store.restore(root, before, ['a.md'])).rejects.toThrow(gone);
    expect(await store.snapshot(root, ['Private'])).toBe(after);
  });

  it('starts over only when the policy changes, if one is given', async () => {
    put('Private/s.md', 'SECRET');
    put('a.md', 'a');
    const before = (await store.snapshot(root, ['Private'], ['Private']))!;
    fs.symlinkSync(file('Private'), file('Alias'));
    const after = (await store.snapshot(root, ['Private', 'Alias'], ['Private']))!;
    expect(await store.read(root, before, 'a.md')).toEqual({ text: 'a' });
    expect((await store.changes(root, before, after)).map((c) => c.path)).toEqual([]);
    expect(stored()).not.toContain('SECRET');
    await store.snapshot(root, ['Private', 'Alias'], ['Private', 'a.md']);
    await expect(store.read(root, before, 'a.md')).rejects.toThrow('no longer available');
  });

  it('compares the policy without regard to order', async () => {
    put('a.md', 'a');
    const id = await store.snapshot(root, ['x', 'y'], ['x', 'y']);
    expect(await store.snapshot(root, ['y', 'x'], ['y', 'x'])).toBe(id);
  });

  it.each(['Work', 'deep/Work'])('leaves alone what a linked parent folder leads to (%s)', async (dir) => {
    put(`${dir}/A.md`, 'work');
    const id = await snap();
    fs.rmSync(file(dir), { recursive: true });
    put('Private/A.md', 'private');
    put('Private/new.md', 'unrelated');
    fs.symlinkSync(file('Private'), file(dir));
    await expect(store.restore(root, id, [`${dir}/A.md`, `${dir}/new.md`])).rejects.toThrow(/Restored 0 files\. 2 could not be restored/);
    expect([text('Private/A.md'), text('Private/new.md')]).toEqual(['private', 'unrelated']);
    expect(fs.existsSync(file('.trash'))).toBe(false);
  });

  it('refuses an exclusion it cannot write as a pattern', async () => {
    await expect(store.snapshot(root, ['a\nb'])).rejects.toThrow('line break');
  });

  it('records files that change into folders and back', async () => {
    put('x', 'file');
    put('y/z.md', 'inside');
    const before = await snap();
    fs.rmSync(file('x'));
    fs.rmSync(file('y'), { recursive: true });
    put('x/n.md', 'n');
    put('y', 'now a file');
    const after = await snap();
    expect(await store.read(root, after, 'x/n.md')).toEqual({ text: 'n' });
    expect(await store.read(root, after, 'y')).toEqual({ text: 'now a file' });
    expect((await store.changes(root, before, after)).map((c) => c.path).sort()).toEqual(['x', 'x/n.md', 'y', 'y/z.md']);
  });

  it('drops checkpoints older than 30 days, once per run', async () => {
    const day = 24 * 60 * 60_000;
    let now = Date.now() - 40 * day;
    const clocked = () => new Checkpoints(path.join(tmp, 'data'), async () => 'git', () => now);
    put('a.md', 'OLD-content');
    const old = (await clocked().snapshot(root))!;
    now += 20 * day;
    put('a.md', 'recent');
    const recent = (await clocked().snapshot(root))!;
    now += 20 * day;
    put('a.md', 'today');
    const running = clocked();
    const today = (await running.snapshot(root))!;
    await expect(running.read(root, old, 'a.md')).rejects.toThrow('no longer available');
    expect(stored()).not.toContain('OLD-content');
    expect(await running.read(root, recent, 'a.md')).toEqual({ text: 'recent' });
    now += 15 * day;
    await running.snapshot(root);
    expect(await running.read(root, recent, 'a.md')).toEqual({ text: 'recent' });
    // An unchanged state gets a fresh id, which the next expiry leaves alone.
    const later = (await clocked().snapshot(root))!;
    expect(later).not.toBe(today);
    await expect(running.read(root, recent, 'a.md')).rejects.toThrow('no longer available');
    now += 20 * day;
    expect(await clocked().snapshot(root)).not.toBe(later);
    expect(await running.read(root, later, 'a.md')).toEqual({ text: 'today' });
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
