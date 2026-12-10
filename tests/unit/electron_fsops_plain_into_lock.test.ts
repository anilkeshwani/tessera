import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as ops from '../../electron/fsOps';

// The main process sees every write of every window on a desktop vault. Inside a lock a window sent
// it, it takes only age-shaped bytes, the lock's own files, a rewrite of a plain file already there,
// and the two writes that say why they are plain. A window with a stale lock list changes nothing.

let root: string;
const AGE = Buffer.concat([Buffer.from(`age-encryption.org/v1\n-> X25519 abc\n${'A'.repeat(43)}\n--- ${'A'.repeat(43)}\n`), Buffer.alloc(40, 7)]);
const refused = /does not write unencrypted files into a locked folder/;

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(process.env.TMPDIR ?? os.tmpdir(), 'tessera-plain-')));
  for (const d of ['Journal', 'Gone', 'Ideas', 'Out']) fs.mkdirSync(path.join(root, d));
  fs.writeFileSync(path.join(root, 'Journal', '.tessera-lock'), '{}');
  fs.writeFileSync(path.join(root, 'Journal', 'flagged.md'), 'from a sync tool');
  fs.writeFileSync(path.join(root, 'Out', 'p.md'), 'plain');
  fs.writeFileSync(path.join(root, 'Out', 'c.md.age'), AGE);
  ops.setPinnedLockRoots(root, [
    { kind: 'folder', root: 'Journal' },
    { kind: 'folder', root: 'Gone' },
    { kind: 'note', root: 'Ideas/Plans.md.age' },
  ]);
});
afterEach(() => {
  ops.setPinnedLockRoots(root, []);
  fs.rmSync(root, { recursive: true, force: true });
});

describe('the main process refuses plaintext inside a lock from any window', () => {
  it('refuses new plain files, in a folder lock, a lock without lock files and a locked note', async () => {
    await expect(ops.writeAtomic(root, 'Journal/x.md', 'secret')).rejects.toThrow(refused);
    await expect(ops.writeAtomic(root, 'Journal/sub/x.bin', new Uint8Array([1, 2, 3]))).rejects.toThrow(refused);
    await expect(ops.writeAtomic(root, 'Journal/.hidden', 'secret')).rejects.toThrow(refused);
    await expect(ops.writeAtomic(root, 'Journal/fake.md.age', 'age-encryption.org/v1\nsecret')).rejects.toThrow(refused);
    await expect(ops.writeAtomic(root, 'Gone/x.md', 'secret')).rejects.toThrow(refused);
    await expect(ops.writeAtomic(root, 'Ideas/Plans.md.age', 'secret')).rejects.toThrow(refused);
    await expect(ops.rename(root, 'Out/p.md', 'Journal/p.md')).rejects.toThrow(refused);
    expect(fs.readdirSync(path.join(root, 'Journal')).sort()).toEqual(['.tessera-lock', 'flagged.md']);
    expect(fs.readdirSync(path.join(root, 'Gone'))).toEqual([]);
  });

  it('takes ciphertext, the lock files, a rewrite of a flagged file and moves inside the lock', async () => {
    await ops.writeAtomic(root, 'Journal/a.md.age', AGE);
    await ops.writeAtomic(root, 'Ideas/Plans.md.age', AGE);
    await ops.writeAtomic(root, 'Journal/.tessera-lock', '{"x":1}');
    await ops.writeAtomic(root, 'Journal/.tessera-key.age', 'key file text');
    await ops.writeAtomic(root, 'Journal/.tessera-key.age.previous', 'key file text');
    await ops.writeAtomic(root, 'Journal/flagged.md', 'edited while unlocked');
    await ops.rename(root, 'Out/c.md.age', 'Journal/c.md.age');
    await ops.rename(root, 'Journal/c.md.age', 'Journal/d.md.age');
    await ops.rename(root, 'Journal/flagged.md', 'Journal/flagged2.md');
    await ops.writeAtomic(root, 'Out/free.md', 'outside any lock');
    await ops.writeAtomic(root, 'Ideas/Other.md', 'beside a locked note');
    expect(fs.readFileSync(path.join(root, 'Journal', 'flagged2.md'), 'utf8')).toBe('edited while unlocked');
  });

  it('takes plain bytes only with one of the two reasons', async () => {
    await ops.writeAtomic(root, 'Journal/.a.md.partial', 'decrypted', { plain: 'decrypt' });
    await ops.rename(root, 'Journal/.a.md.partial', 'Journal/a.md');
    await ops.writeAtomic(root, 'Journal/synced.md', 'from another device', { plain: 'outside' });
    await expect(ops.writeAtomic(root, 'Journal/y.md', 'secret', { plain: 'because' as never })).rejects.toThrow(refused);
  });
});
