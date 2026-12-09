import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as ops from '../../electron/fsOps';

// The main-process half of the write guard (docs/ENCRYPTION_FORMAT.md, "The write guard"): a write
// whose real target differs from the requested path is refused when that target is inside a lock.

let root: string;
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(process.env.TMPDIR ?? os.tmpdir(), 'tessera-link-')));
  fs.mkdirSync(path.join(root, 'Journal'));
  fs.writeFileSync(path.join(root, 'Journal', '.tessera-lock'), '{}');
  fs.symlinkSync(path.join(root, 'Journal'), path.join(root, 'Link'));
  fs.mkdirSync(path.join(root, 'Ideas'));
  fs.writeFileSync(path.join(root, 'Ideas', 'Plans.md.age'), 'age-encryption.org/v1\n');
  fs.writeFileSync(path.join(root, 'Ideas', '.Plans.md.age.tessera-lock'), '{}');
  fs.symlinkSync(path.join(root, 'Ideas', 'Plans.md.age'), path.join(root, 'Shortcut.md.age'));
  fs.symlinkSync(path.join(root, 'Ideas', 'Plans.md'), path.join(root, 'Shortcut.md'));
  fs.mkdirSync(path.join(root, 'Out'));
  fs.writeFileSync(path.join(root, 'Out', 'p.md'), 'plain');
  ops.setPinnedLockRoots(root, []);
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const refused = /symlink or another spelling into a locked folder or note/;

describe('writes the main process refuses', () => {
  it('a symlinked parent into a locked folder: text, folders and renames', async () => {
    await expect(ops.writeAtomic(root, 'Link/x.md', 'secret')).rejects.toThrow(refused);
    await expect(ops.mkdir(root, 'Link/Sub')).rejects.toThrow(refused);
    await expect(ops.rename(root, 'Out/p.md', 'Link/p.md')).rejects.toThrow(refused);
    expect(fs.readdirSync(path.join(root, 'Journal')).sort()).toEqual(['.tessera-lock']);
  });

  it('a symlink to a locked note, encrypted or plain name', async () => {
    await expect(ops.writeAtomic(root, 'Shortcut.md.age', 'secret')).rejects.toThrow(refused);
    // Ideas/Plans.md does not exist, so the link dangles and the resolver refuses it first.
    await expect(ops.writeAtomic(root, 'Shortcut.md', 'secret')).rejects.toThrow(/locked folder or note|dangling symlink/);
    expect(fs.existsSync(path.join(root, 'Ideas', 'Plans.md'))).toBe(false);
  });

  it('a folder that holds only the key file counts as locked', async () => {
    fs.rmSync(path.join(root, 'Journal', '.tessera-lock'));
    fs.writeFileSync(path.join(root, 'Journal', '.tessera-key.age'), 'key');
    await expect(ops.writeAtomic(root, 'Link/x.md', 'secret')).rejects.toThrow(refused);
  });

  it('a pinned root stays locked after its lock files are deleted', async () => {
    fs.rmSync(path.join(root, 'Journal', '.tessera-lock'));
    await ops.writeAtomic(root, 'Link/before-pin.md', 'no lock known');
    ops.setPinnedLockRoots(root, [{ kind: 'folder', root: 'Journal' }]);
    await expect(ops.writeAtomic(root, 'Link/x.md', 'secret')).rejects.toThrow(refused);
  });

  it('a differently cased alias of a locked folder, on a case-insensitive volume', async () => {
    if (!fs.existsSync(path.join(root, 'JOURNAL'))) return; // case-sensitive volume: nothing to alias
    await expect(ops.writeAtomic(root, 'journal/x.md', 'secret')).rejects.toThrow(refused);
  });

  it('an error other than "not found" while looking for a lock refuses the write', async () => {
    const io = {
      realpath: (p: string) => fs.promises.realpath(p),
      lstat: (p: string) => (p.endsWith('.tessera-lock') ? Promise.reject(Object.assign(new Error('EIO: busy'), { code: 'EIO' })) : fs.promises.lstat(p)),
    };
    await expect(ops.refuseLinkIntoLock(root, 'Link/x.md', path.join(root, 'Out', 'x.md'), io)).rejects.toThrow(/EIO/);
  });
});

describe('pinned locks are found by identity, in any spelling the volume treats as the same', () => {
  it('a pin sent in NFC matches a folder stored in NFD', async () => {
    const nfd = 'Cafe\u0301';
    fs.mkdirSync(path.join(root, nfd));
    fs.symlinkSync(path.join(root, nfd), path.join(root, 'CafeLink'));
    ops.setPinnedLockRoots(root, [{ kind: 'folder', root: 'Café' }]);
    await expect(ops.writeAtomic(root, 'CafeLink/x.md', 'secret')).rejects.toThrow(refused);
  });

  it('a pin in another case matches on a case-insensitive volume', async () => {
    if (!fs.existsSync(path.join(root, 'JOURNAL'))) return; // case-sensitive volume: case is identity there
    fs.rmSync(path.join(root, 'Journal', '.tessera-lock'));
    ops.setPinnedLockRoots(root, [{ kind: 'folder', root: 'journal' }]);
    await expect(ops.writeAtomic(root, 'Link/x.md', 'secret')).rejects.toThrow(refused);
  });

  it('a pinned note lock covers its plain name after the lock files are gone', async () => {
    fs.rmSync(path.join(root, 'Ideas', '.Plans.md.age.tessera-lock'));
    fs.writeFileSync(path.join(root, 'Ideas', 'Plans.md'), 'flagged plain copy');
    fs.symlinkSync(path.join(root, 'Ideas', 'Plans.md'), path.join(root, 'Shortcut2.md'));
    await ops.writeAtomic(root, 'Shortcut2.md', 'before the pin');
    ops.setPinnedLockRoots(root, [{ kind: 'note', root: 'Ideas/Plans.md.age' }]);
    await expect(ops.writeAtomic(root, 'Shortcut2.md', 'secret')).rejects.toThrow(refused);
  });
});

describe('writes the main process leaves to the renderer', () => {
  it('direct writes, inside a locked folder or anywhere else', async () => {
    await ops.writeAtomic(root, 'Journal/x.md.age', 'age-encryption.org/v1\n...');
    await ops.writeAtomic(root, 'Out/free.md', 'plain');
    await ops.writeAtomic(root, 'Link-free.md', 'plain');
    expect(fs.existsSync(path.join(root, 'Journal', 'x.md.age'))).toBe(true);
  });
});
