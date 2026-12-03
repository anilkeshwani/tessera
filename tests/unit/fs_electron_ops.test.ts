import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as ops from '../../electron/fsOps';
import { watchVault } from '../../electron/watcher';
import type { FsEvent } from '../../src/core/fs/VaultFS';

let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'tessera-fs-'));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('electron fsOps', () => {
  it('writes atomically, creates parents and leaves no temp files', async () => {
    const st = await ops.writeAtomic(root, 'a/b/c.md', 'hello');
    expect(st.type).toBe('file');
    expect(st.size).toBe(5);
    expect(await ops.readText(root, 'a/b/c.md')).toBe('hello');
    await ops.writeAtomic(root, 'a/b/c.md', new Uint8Array([104, 105]));
    expect(await ops.readText(root, 'a/b/c.md')).toBe('hi');
    expect(fs.readdirSync(path.join(root, 'a/b'))).toEqual(['c.md']);
  });

  it('listAll skips dot folders and includes folders', async () => {
    await ops.writeAtomic(root, 'n/one.md', '1');
    await ops.writeAtomic(root, 'n/deep/two.md', '2');
    await ops.writeAtomic(root, '.obsidian/app.json', '{}');
    await ops.writeAtomic(root, '.git/HEAD', 'x');
    await ops.mkdir(root, 'empty');
    const paths = (await ops.listAll(root)).map((e) => e.path).sort();
    expect(paths).toEqual(['empty', 'n', 'n/deep', 'n/deep/two.md', 'n/one.md']);
  });

  it('list includes dot entries for one level', async () => {
    await ops.writeAtomic(root, '.obsidian/app.json', '{}');
    await ops.writeAtomic(root, 'x.md', '');
    expect((await ops.list(root, '')).map((e) => e.path).sort()).toEqual(['.obsidian', 'x.md']);
    expect((await ops.list(root, '.obsidian')).map((e) => e.path)).toEqual(['.obsidian/app.json']);
    expect(await ops.list(root, 'missing')).toEqual([]);
  });

  it('readTextMany yields null for missing files', async () => {
    await ops.writeAtomic(root, 'a.md', 'A');
    expect(await ops.readTextMany(root, ['a.md', 'nope.md'])).toEqual(['A', null]);
  });

  it('stat returns null for missing paths', async () => {
    expect(await ops.stat(root, 'nope')).toBeNull();
    expect((await ops.stat(root, ''))?.type).toBe('folder');
  });

  it('rename moves folders, refuses existing targets and self-moves', async () => {
    await ops.writeAtomic(root, 'f/a.md', 'a');
    await ops.writeAtomic(root, 'g.md', 'g');
    await ops.rename(root, 'f', 'z/f2');
    expect(await ops.readText(root, 'z/f2/a.md')).toBe('a');
    await expect(ops.rename(root, 'g.md', 'z/f2/a.md')).rejects.toThrow(/EEXIST/);
    await expect(ops.rename(root, 'z', 'z/inner')).rejects.toThrow(/EINVAL/);
    await expect(ops.rename(root, 'missing', 'x')).rejects.toThrow();
  });

  it('remove is recursive, tolerates missing paths and refuses the root', async () => {
    await ops.writeAtomic(root, 'd/e/f.md', 'x');
    await ops.remove(root, 'd');
    await ops.remove(root, 'd');
    expect(await ops.stat(root, 'd')).toBeNull();
    await expect(ops.remove(root, '')).rejects.toThrow();
  });

  it('refuses traversal on every operation', async () => {
    await expect(ops.readText(root, '../x')).rejects.toThrow(/escapes/);
    await expect(ops.writeAtomic(root, '../x', 'a')).rejects.toThrow(/escapes/);
    await expect(ops.rename(root, 'a', '../b')).rejects.toThrow(/escapes/);
    await expect(ops.remove(root, '../..')).rejects.toThrow(/escapes/);
    await expect(ops.mkdir(root, 'a/../../b')).rejects.toThrow(/escapes/);
  });
});

// FSEvents streams fail with EMFILE inside the macOS Seatbelt sandbox; set TESSERA_SANDBOX=1 there.
describe('watchVault', () => {
  it.skipIf(process.env.TESSERA_SANDBOX === '1')('batches create, modify and delete events after the debounce', async () => {
    await ops.writeAtomic(root, 'existing.md', 'x');
    const batches: FsEvent[][] = [];
    const stop = watchVault(root, (e) => batches.push(e), 50);
    await new Promise((r) => setTimeout(r, 300));
    fs.writeFileSync(path.join(root, 'new.md'), 'n');
    fs.writeFileSync(path.join(root, 'existing.md'), 'changed');
    fs.mkdirSync(path.join(root, '.hidden'));
    fs.writeFileSync(path.join(root, '.hidden', 'x'), 'ignored');
    await new Promise((r) => setTimeout(r, 600));
    fs.rmSync(path.join(root, 'new.md'));
    await new Promise((r) => setTimeout(r, 600));
    stop();
    const all = batches.flat();
    expect(all.find((e) => e.path === 'new.md' && e.type === 'create')).toBeTruthy();
    expect(all.find((e) => e.path === 'existing.md' && e.type === 'modify')).toBeTruthy();
    expect(all.find((e) => e.path === 'new.md' && e.type === 'delete')).toBeTruthy();
    expect(all.some((e) => e.path.startsWith('.hidden'))).toBe(false);
  });
});
