import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as ops from '../../electron/fsOps';
import { tempDir } from './remote_testkit';

const dirs: string[] = [];
const mk = () => {
  const d = tempDir('tessera-review-fs-');
  dirs.push(d);
  return d;
};
afterEach(() => {
  vi.restoreAllMocks();
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('rename onto an existing name', () => {
  it('decides by device and inode', () => {
    expect(ops.renameMayReplace({ dev: 1, ino: 5 }, null)).toBe(true);
    expect(ops.renameMayReplace({ dev: 1, ino: 5 }, { dev: 1, ino: 5 })).toBe(true);
    expect(ops.renameMayReplace({ dev: 1, ino: 5 }, { dev: 1, ino: 6 })).toBe(false);
    expect(ops.renameMayReplace({ dev: 1, ino: 5 }, { dev: 2, ino: 5 })).toBe(false);
  });

  it('never replaces a different file whose name differs only in case', async () => {
    const root = mk();
    fs.writeFileSync(path.join(root, 'Foo.md'), 'upper');
    const insensitive = fs.existsSync(path.join(root, 'foo.md'));
    if (insensitive) {
      // One file under two spellings: the case-only rename is allowed.
      await ops.rename(root, 'Foo.md', 'foo.md');
      expect(fs.readdirSync(root)).toEqual(['foo.md']);
      expect(fs.readFileSync(path.join(root, 'foo.md'), 'utf8')).toBe('upper');
      return;
    }
    fs.writeFileSync(path.join(root, 'foo.md'), 'lower');
    await expect(ops.rename(root, 'Foo.md', 'foo.md')).rejects.toThrow(/EEXIST/);
    expect(fs.readFileSync(path.join(root, 'Foo.md'), 'utf8')).toBe('upper');
    expect(fs.readFileSync(path.join(root, 'foo.md'), 'utf8')).toBe('lower');
  });

  it('refuses an unrelated existing destination', async () => {
    const root = mk();
    fs.writeFileSync(path.join(root, 'a.md'), 'a');
    fs.writeFileSync(path.join(root, 'b.md'), 'b');
    await expect(ops.rename(root, 'a.md', 'b.md')).rejects.toThrow(/EEXIST/);
  });
});

describe('temporary files', () => {
  it('keeps a long target name under the 255 byte limit and inside the cleanup pattern', async () => {
    const root = mk();
    const name = `${'n'.repeat(240)}.md`;
    expect(Buffer.byteLength(path.basename(ops.tempName(path.join(root, name))))).toBeLessThanOrEqual(255);
    expect(ops.TEMP_NAME_PATTERN.test(path.basename(ops.tempName(path.join(root, name))))).toBe(true);
    expect(ops.TEMP_NAME_PATTERN.test(path.basename(ops.tempName(path.join(root, 'note.md'))))).toBe(true);
    await ops.writeChecked(root, name, 'long');
    expect(fs.readFileSync(path.join(root, name), 'utf8')).toBe('long');
    expect(fs.readdirSync(root)).toEqual([name]);
  });

  it('creates them exclusively and never writes through a planted file', async () => {
    const root = mk();
    const victim = path.join(root, 'victim.txt');
    fs.writeFileSync(victim, 'keep me');
    const first = Buffer.from('deadbeef', 'hex');
    const real = crypto.randomBytes.bind(crypto);
    let calls = 0;
    vi.spyOn(crypto, 'randomBytes').mockImplementation(((n: number) => (calls++ === 0 ? first : real(n))) as typeof crypto.randomBytes);
    fs.symlinkSync(victim, path.join(root, '.note.md.tessera-tmp-deadbeef'));
    await ops.writeChecked(root, 'note.md', 'new text');
    expect(fs.readFileSync(victim, 'utf8')).toBe('keep me');
    expect(fs.readFileSync(path.join(root, 'note.md'), 'utf8')).toBe('new text');
  });

  it('removes only old regular temporaries, without following symlinks or entering hidden folders', async () => {
    const root = mk();
    fs.mkdirSync(path.join(root, 'sub'));
    fs.mkdirSync(path.join(root, '.git'));
    const old = new Date(Date.now() - 2 * 3600 * 1000);
    const make = (rel: string, age: Date | null) => {
      const f = path.join(root, rel);
      fs.writeFileSync(f, 'x');
      if (age) fs.utimesSync(f, age, age);
      return f;
    };
    const stale = make('.a.md.tessera-tmp-0123abcd', old);
    const staleNested = make('sub/.b.md.tessera-tmp-0123abcd', old);
    const fresh = make('.c.md.tessera-tmp-0123abcd', null);
    const other = make('.d.md.swp', old);
    const wrongHex = make('.e.md.tessera-tmp-xyz', old);
    const hidden = make('.git/.f.tessera-tmp-0123abcd', old);
    const outside = tempDir('tessera-review-outside-');
    dirs.push(outside);
    const target = path.join(outside, 'target.txt');
    fs.writeFileSync(target, 'x');
    fs.utimesSync(target, old, old);
    fs.symlinkSync(target, path.join(root, '.link.md.tessera-tmp-0123abcd'));
    fs.symlinkSync(outside, path.join(root, 'linkdir'));
    make('.g.tessera-tmp-0123abcd', old);
    fs.rmSync(path.join(root, '.g.tessera-tmp-0123abcd'));
    expect(await ops.cleanStaleUploadTemps(root)).toBe(2);
    for (const gone of [stale, staleNested]) expect(fs.existsSync(gone)).toBe(false);
    for (const kept of [fresh, other, wrongHex, hidden, target]) expect(fs.existsSync(kept)).toBe(true);
    expect(fs.lstatSync(path.join(root, '.link.md.tessera-tmp-0123abcd')).isSymbolicLink()).toBe(true);
  });
});

describe('special files', () => {
  const fifo = (root: string, name: string) => {
    try {
      execFileSync('mkfifo', [path.join(root, name)]);
      return true;
    } catch {
      return false;
    }
  };

  it('lists only regular files and folders, and refuses to open a FIFO', async () => {
    const root = mk();
    fs.writeFileSync(path.join(root, 'a.md'), 'a');
    fs.mkdirSync(path.join(root, 'dir'));
    if (!fifo(root, 'pipe.md')) return;
    expect((await ops.listAll(root)).map((e) => e.path).sort()).toEqual(['a.md', 'dir']);
    expect((await ops.list(root, '')).map((e) => e.path).sort()).toEqual(['a.md', 'dir']);
    await expect(ops.readText(root, 'pipe.md')).rejects.toThrow(/EINVAL/);
    await expect(ops.readTextWithStat(root, 'pipe.md')).rejects.toThrow(/EINVAL/);
    await expect(ops.readBinary(root, 'pipe.md')).rejects.toThrow(/EINVAL/);
    await expect(ops.readText(root, 'dir')).rejects.toThrow(/EISDIR/);
    expect(await ops.readText(root, 'a.md')).toBe('a');
  });
});
