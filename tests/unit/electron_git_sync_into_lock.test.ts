// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as ops from '../../electron/fsOps';
import { ElectronFS } from '@/core/fs/electron';
import { writeFromOutside } from '@/core/fs/writeGuard';

// Git sync into a vault with a lock, through the same main-process check every window write passes:
// the renderer's fs adapter over the real `writeAtomic`, and a real repository for the checkout.

let root: string;
let vfs: ElectronFS;
const refused = /does not write unencrypted files into a locked folder/;
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: root, stdio: 'pipe' }).toString();

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(process.env.TMPDIR ?? os.tmpdir(), 'tessera-gitsync-')));
  fs.mkdirSync(path.join(root, 'Journal'));
  fs.writeFileSync(path.join(root, 'Journal', '.tessera-lock'), '{}');
  ops.setPinnedLockRoots(root, [{ kind: 'folder', root: 'Journal' }]);
  const plainOf = (o?: { plain?: 'decrypt' | 'outside' }) => (o?.plain ? { plain: o.plain } : {});
  (window as unknown as { tesseraNative: unknown }).tesseraNative = {
    fs: {
      writeText: (_id: string, rel: string, data: string, o?: { plain?: 'decrypt' | 'outside' }) => ops.writeAtomic(root, rel, data, plainOf(o)),
      writeBinary: (_id: string, rel: string, data: Uint8Array, o?: { plain?: 'decrypt' | 'outside' }) => ops.writeAtomic(root, rel, data, plainOf(o)),
    },
  };
  vfs = new ElectronFS({ id: 'v', name: 'v' } as never);
});
afterEach(() => {
  ops.setPinnedLockRoots(root, []);
  delete (window as unknown as { tesseraNative?: unknown }).tesseraNative;
  fs.rmSync(root, { recursive: true, force: true });
});

describe('Git sync into a vault with a lock', () => {
  it('lands a file from another device through the main-process check, and only with the sync reason', async () => {
    const data = new TextEncoder().encode('from another device');
    await expect(vfs.writeBinary('Journal/synced.md', data)).rejects.toThrow(refused);
    expect(fs.existsSync(path.join(root, 'Journal', 'synced.md'))).toBe(false);
    await writeFromOutside(vfs, 'Journal/synced.md', () => vfs.writeBinary('Journal/synced.md', data));
    expect(fs.readFileSync(path.join(root, 'Journal', 'synced.md'), 'utf8')).toBe('from another device');
    // The reason covers that one path for that one call.
    await expect(writeFromOutside(vfs, 'Journal/synced.md', () => vfs.writeBinary('Journal/other.md', data))).rejects.toThrow(refused);
    await expect(vfs.writeText('Journal/later.md', 'typed here')).rejects.toThrow(refused);
  });

  it('keeps a real checkout and pull working in a repository that holds a lock', async () => {
    git('init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(root, 'Journal', 'a.md.age'), 'ciphertext stand-in');
    git('add', '.');
    git('commit', '-q', '-m', 'base');
    git('checkout', '-q', '-b', 'other-device');
    fs.writeFileSync(path.join(root, 'Journal', 'plain.md'), 'written on a device without the lock');
    fs.writeFileSync(path.join(root, 'Journal', 'a.md.age'), 'ciphertext stand-in 2');
    git('add', '.');
    git('commit', '-q', '-m', 'other device');
    git('checkout', '-q', 'main');
    expect(fs.existsSync(path.join(root, 'Journal', 'plain.md'))).toBe(false);
    // Git itself writes the work tree; the check on window writes does not stand in its way.
    git('merge', '-q', '--ff-only', 'other-device');
    expect(fs.readFileSync(path.join(root, 'Journal', 'plain.md'), 'utf8')).toBe('written on a device without the lock');
    expect(fs.readFileSync(path.join(root, 'Journal', 'a.md.age'), 'utf8')).toBe('ciphertext stand-in 2');
    expect(git('status', '--porcelain')).toBe('');
    // The synced plain file can be rewritten in place (it is flagged in the app), and nothing new and plain lands beside it.
    await vfs.writeText('Journal/plain.md', 'edited');
    await expect(vfs.writeText('Journal/new.md', 'secret')).rejects.toThrow(refused);
    expect(git('status', '--porcelain').trim()).toBe('M Journal/plain.md');
  });
});
