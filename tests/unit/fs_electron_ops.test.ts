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
  it('removes only old atomic temp files directly inside the config folder', async () => {
    const config = path.join(root, '.tessera');
    fs.mkdirSync(config);
    for (const name of ['.workspace.json.tessera-tmp-deadbeef', 'workspace.json', 'user.tessera-tmp-deadbeef', '.notes.tessera-tmp-custom']) fs.writeFileSync(path.join(config, name), 'keep or clean');
    fs.writeFileSync(path.join(root, '.user.md.tessera-tmp-deadbeef'), 'user file');
    const cutoff = Date.now() + 1000;
    await ops.cleanStaleConfigTemps(root, cutoff);
    expect(fs.readdirSync(config).sort()).toEqual(['.notes.tessera-tmp-custom', 'user.tessera-tmp-deadbeef', 'workspace.json']);
    expect(fs.existsSync(path.join(root, '.user.md.tessera-tmp-deadbeef'))).toBe(true);
    fs.writeFileSync(path.join(config, '.settings.json.tessera-tmp-aabbccdd'), 'in flight');
    await ops.cleanStaleConfigTemps(root, Date.now() - 1000);
    expect(fs.existsSync(path.join(config, '.settings.json.tessera-tmp-aabbccdd'))).toBe(true);
  });

  it('does not follow a config directory symlink when cleaning stale files', async () => {
    fs.mkdirSync(path.join(root, 'user'));
    fs.writeFileSync(path.join(root, 'user/.workspace.json.tessera-tmp-deadbeef'), 'user file');
    fs.symlinkSync(path.join(root, 'user'), path.join(root, '.tessera'));
    await ops.cleanStaleConfigTemps(root, Date.now() + 1000);
    expect(fs.readdirSync(path.join(root, 'user'))).toEqual(['.workspace.json.tessera-tmp-deadbeef']);
  });

  it('writes atomically, creates parents and leaves no temp files', async () => {
    const st = await ops.writeAtomic(root, 'a/b/c.md', 'hello');
    expect(st.type).toBe('file');
    expect(st.size).toBe(5);
    expect(await ops.readText(root, 'a/b/c.md')).toBe('hello');
    await ops.writeAtomic(root, 'a/b/c.md', new Uint8Array([104, 105]));
    expect(await ops.readText(root, 'a/b/c.md')).toBe('hi');
    expect(fs.readdirSync(path.join(root, 'a/b'))).toEqual(['c.md']);
  });

  it('finishes overlapping writes to the same config file in request order', async () => {
    await Promise.all(Array.from({ length: 10 }, (_, i) => ops.writeAtomic(root, '.tessera/workspace.json', JSON.stringify({ last: i, data: 'x'.repeat((10 - i) * 10000) }))));
    expect(JSON.parse(await ops.readText(root, '.tessera/workspace.json')).last).toBe(9);
    expect(fs.readdirSync(path.join(root, '.tessera'))).toEqual(['workspace.json']);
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
    fs.mkdirSync(path.join(root, '.tessera'));
    fs.writeFileSync(path.join(root, '.tessera', 'keybindings.json'), '[]');
    fs.writeFileSync(path.join(root, '.tessera', 'other.json'), '{}');
    await new Promise((r) => setTimeout(r, 600));
    fs.rmSync(path.join(root, 'new.md'));
    await new Promise((r) => setTimeout(r, 600));
    stop();
    const all = batches.flat();
    expect(all.find((e) => e.path === 'new.md' && e.type === 'create')).toBeTruthy();
    expect(all.find((e) => e.path === 'existing.md' && e.type === 'modify')).toBeTruthy();
    expect(all.find((e) => e.path === 'new.md' && e.type === 'delete')).toBeTruthy();
    expect(all.some((e) => e.path.startsWith('.hidden'))).toBe(false);
    expect(all.some((e) => e.path === '.tessera/keybindings.json')).toBe(true);
    expect(all.some((e) => e.path === '.tessera/other.json')).toBe(false);
  });

  it.skipIf(process.env.TESSERA_SANDBOX === '1')('classifies changes against a listing it was given instead of listing again', async () => {
    await ops.writeAtomic(root, 'listed.md', 'x');
    await ops.writeAtomic(root, 'unlisted.md', 'x');
    const batches: FsEvent[][] = [];
    // The given listing names only listed.md, so a change to unlisted.md proves no second listing ran.
    const stop = watchVault(root, (e) => batches.push(e), 50, ['listed.md']);
    await new Promise((r) => setTimeout(r, 300));
    fs.writeFileSync(path.join(root, 'listed.md'), 'changed');
    fs.writeFileSync(path.join(root, 'unlisted.md'), 'changed');
    await new Promise((r) => setTimeout(r, 600));
    stop();
    const all = batches.flat();
    expect(all.find((e) => e.path === 'listed.md')?.type).toBe('modify');
    expect(all.find((e) => e.path === 'unlisted.md')?.type).toBe('create');
  });
});

describe('watchVault folders', () => {
  it.skipIf(process.env.TESSERA_SANDBOX === '1')('reports the notes inside a folder that is moved in or renamed', async () => {
    const vault = path.join(root, 'vault');
    fs.mkdirSync(path.join(vault, 'Old name', 'Sub'), { recursive: true });
    fs.writeFileSync(path.join(vault, 'Old name', 'Sub', 'deep.md'), 'd');
    fs.mkdirSync(path.join(root, 'outside', 'Inner'), { recursive: true });
    fs.writeFileSync(path.join(root, 'outside', 'top.md'), 't');
    fs.writeFileSync(path.join(root, 'outside', 'Inner', 'note.md'), 'n');
    const batches: FsEvent[][] = [];
    const stop = watchVault(vault, (e) => batches.push(e), 50, (await ops.listAll(vault)).map((e) => e.path));
    await new Promise((r) => setTimeout(r, 300));
    fs.renameSync(path.join(root, 'outside'), path.join(vault, 'Moved in'));
    fs.renameSync(path.join(vault, 'Old name'), path.join(vault, 'New name'));
    await new Promise((r) => setTimeout(r, 800));
    stop();
    const seen = Object.fromEntries(batches.flat().map((e) => [e.path, e.type]));
    expect(seen).toEqual({
      'Moved in': 'create', 'Moved in/top.md': 'create', 'Moved in/Inner': 'create', 'Moved in/Inner/note.md': 'create',
      'Old name': 'delete',
      'New name': 'create', 'New name/Sub': 'create', 'New name/Sub/deep.md': 'create',
    });
  });
});

describe('symlinks that leave the vault', () => {
  it('refuses reads, writes and listings through them and still lets the link be removed', async () => {
    const fsn = await import('node:fs');
    const os = await import('node:os');
    const nodePath = await import('node:path');
    const ops = await import('../../electron/fsOps');
    const base = fsn.mkdtempSync(nodePath.join(process.env.TMPDIR ?? os.tmpdir(), 'tessera-symlink-'));
    const root = nodePath.join(base, 'vault');
    const outside = nodePath.join(base, 'outside');
    fsn.mkdirSync(root);
    fsn.mkdirSync(outside);
    fsn.writeFileSync(nodePath.join(outside, 'secret.md'), 'secret');
    fsn.writeFileSync(nodePath.join(root, 'real.md'), 'real');
    fsn.symlinkSync(nodePath.join(outside, 'secret.md'), nodePath.join(root, 'leak.md'));
    fsn.symlinkSync(outside, nodePath.join(root, 'dir'));
    fsn.symlinkSync(nodePath.join(outside, 'missing.md'), nodePath.join(root, 'dangling.md'));
    fsn.symlinkSync(nodePath.join(root, 'real.md'), nodePath.join(root, 'inner.md'));

    await expect(ops.readText(root, 'leak.md')).rejects.toThrow(/EACCES/);
    await expect(ops.readText(root, 'dir/secret.md')).rejects.toThrow(/EACCES/);
    await expect(ops.writeAtomic(root, 'leak.md', 'x')).rejects.toThrow(/EACCES/);
    await expect(ops.writeAtomic(root, 'dir/new.md', 'x')).rejects.toThrow(/EACCES/);
    await expect(ops.writeAtomic(root, 'dangling.md', 'x')).rejects.toThrow(/EACCES/);
    await expect(ops.list(root, 'dir')).rejects.toThrow(/EACCES/);
    await expect(ops.remove(root, 'dir/secret.md')).rejects.toThrow(/EACCES/);
    expect(fsn.readFileSync(nodePath.join(outside, 'secret.md'), 'utf8')).toBe('secret');
    expect(fsn.existsSync(nodePath.join(outside, 'new.md'))).toBe(false);
    expect(fsn.existsSync(nodePath.join(outside, 'missing.md'))).toBe(false);

    expect(await ops.readText(root, 'inner.md')).toBe('real');
    await ops.writeAtomic(root, 'inner.md', 'changed');
    expect(fsn.readFileSync(nodePath.join(root, 'real.md'), 'utf8')).toBe('changed');

    await ops.remove(root, 'leak.md');
    expect(fsn.existsSync(nodePath.join(outside, 'secret.md'))).toBe(true);
    fsn.rmSync(base, { recursive: true, force: true });
  });
});
