import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as ops from '../../electron/fsOps';

// The renderer guards locked folders by vault path; a symlink must not lead around that guard.

let root: string;
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(process.env.TMPDIR ?? os.tmpdir(), 'tessera-link-')));
  fs.mkdirSync(path.join(root, 'Journal'));
  fs.writeFileSync(path.join(root, 'Journal', '.tessera-lock'), '{}');
  fs.symlinkSync(path.join(root, 'Journal'), path.join(root, 'Link'));
  fs.mkdirSync(path.join(root, 'Out'));
  fs.writeFileSync(path.join(root, 'Out', 'p.md'), 'plain');
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('writes through a symlink into a locked folder', () => {
  it('are refused for text, folders and renames', async () => {
    await expect(ops.writeAtomic(root, 'Link/x.md', 'secret')).rejects.toThrow(/symlink into a locked folder/);
    await expect(ops.mkdir(root, 'Link/Sub')).rejects.toThrow(/symlink into a locked folder/);
    await expect(ops.rename(root, 'Out/p.md', 'Link/p.md')).rejects.toThrow(/symlink into a locked folder/);
    expect(fs.readdirSync(path.join(root, 'Journal')).sort()).toEqual(['.tessera-lock']);
  });

  it('leave direct writes to the locked folder and other folders alone', async () => {
    await ops.writeAtomic(root, 'Journal/x.md.age', 'age-encryption.org/v1\n...');
    await ops.writeAtomic(root, 'Out/free.md', 'plain');
    expect(fs.existsSync(path.join(root, 'Journal', 'x.md.age'))).toBe(true);
  });
});
