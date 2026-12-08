import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import * as ops from '../../electron/fsOps';
import { tempDir } from './remote_testkit';
import { NFC_NAME, NFD_NAME, normalizationSensitive } from './remote_unicode_testkit';

const distinct = normalizationSensitive();
const suite = distinct ? describe : describe.skip;
if (!distinct) console.info('remote_unicode_fsops: skipped, this file system treats NFC and NFD names as one');

suite('fsOps on a file system that keeps NFC and NFD names apart', () => {
  let root: string;
  beforeEach(() => {
    root = tempDir('tessera-nfd-');
  });
  afterEach(() => {
    ops.setDuplicateLogger(null);
    fs.rmSync(root, { recursive: true, force: true });
  });
  const disk = (...p: string[]) => path.join(root, ...p);

  it('lists an NFD-named file once, under its NFC path', async () => {
    fs.writeFileSync(disk(NFD_NAME), 'x');
    expect((await ops.listAll(root)).map((e) => e.path)).toEqual([NFC_NAME]);
    expect((await ops.list(root, '')).map((e) => e.path)).toEqual([NFC_NAME]);
    expect(fs.readdirSync(root)).toEqual([NFD_NAME]);
  });

  it('reads, stats and lists through the NFC path', async () => {
    fs.mkdirSync(disk('déjà'.normalize('NFD')));
    fs.writeFileSync(disk('déjà'.normalize('NFD'), NFD_NAME), 'hello');
    const rel = `déjà/${NFC_NAME}`;
    expect(await ops.readText(root, rel)).toBe('hello');
    expect((await ops.stat(root, rel))?.size).toBe(5);
    expect((await ops.list(root, 'déjà')).map((e) => e.path)).toEqual([rel]);
    expect((await ops.listAll(root)).map((e) => e.path).sort()).toEqual(['déjà', rel]);
  });

  it('writes in place with a conflict check and keeps the NFD name', async () => {
    fs.writeFileSync(disk(NFD_NAME), 'one');
    const st = (await ops.stat(root, NFC_NAME))!;
    await ops.writeAtomic(root, NFC_NAME, 'two', { ifMatch: { mtime: st.mtime, size: st.size } });
    expect(fs.readdirSync(root)).toEqual([NFD_NAME]);
    expect(fs.readFileSync(disk(NFD_NAME), 'utf8')).toBe('two');
    await expect(ops.writeAtomic(root, NFC_NAME, 'three', { ifMatch: { mtime: 1, size: 1, hash: 'nope' } })).rejects.toThrow(/ECONFLICT/);
    await expect(ops.writeAtomic(root, NFC_NAME, 'x', { ifMatch: { absent: true } })).rejects.toThrow(/ECONFLICT/);
  });

  it('creates a new file under the NFC name', async () => {
    await ops.writeAtomic(root, NFC_NAME, 'new');
    expect(fs.readdirSync(root)).toEqual([NFC_NAME]);
    await ops.writeAtomic(root, 'néw/inner.md', 'deep');
    expect(fs.readdirSync(root).sort()).toEqual([NFC_NAME, 'néw'].sort());
  });

  it('writes below an NFD folder', async () => {
    const dirNfd = 'déjà'.normalize('NFD');
    fs.mkdirSync(disk(dirNfd));
    await ops.writeAtomic(root, 'déjà/n.md', 'x');
    expect(fs.readdirSync(root)).toEqual([dirNfd]);
    expect(fs.readdirSync(disk(dirNfd))).toEqual(['n.md']);
    await ops.mkdir(root, 'déjà/sub');
    expect(fs.readdirSync(disk(dirNfd)).sort()).toEqual(['n.md', 'sub']);
  });

  it('renames an NFD file to a new name, which is written in NFC', async () => {
    fs.writeFileSync(disk(NFD_NAME), 'x');
    await ops.rename(root, NFC_NAME, 'résumé.md');
    expect(fs.readdirSync(root)).toEqual(['résumé.md']);
  });

  it('treats a rename to the same name as a no-op', async () => {
    fs.writeFileSync(disk(NFD_NAME), 'x');
    await ops.rename(root, NFC_NAME, NFC_NAME);
    expect(fs.readdirSync(root)).toEqual([NFD_NAME]);
    expect(fs.readFileSync(disk(NFD_NAME), 'utf8')).toBe('x');
  });

  it('refuses a rename onto an existing NFD sibling', async () => {
    fs.writeFileSync(disk(NFD_NAME), 'x');
    fs.writeFileSync(disk('other.md'), 'y');
    await expect(ops.rename(root, 'other.md', NFC_NAME)).rejects.toThrow(/EEXIST/);
  });

  it('removes an NFD file through its NFC path', async () => {
    fs.writeFileSync(disk(NFD_NAME), 'x');
    await ops.remove(root, NFC_NAME);
    expect(fs.readdirSync(root)).toEqual([]);
  });

  it('lists only the NFC entry when both spellings exist, reads it, and logs the folder once', async () => {
    const lines: string[] = [];
    ops.setDuplicateLogger((m) => lines.push(m));
    fs.mkdirSync(disk('notes'));
    fs.writeFileSync(disk('notes', NFC_NAME), 'nfc');
    fs.writeFileSync(disk('notes', NFD_NAME), 'nfd');
    expect((await ops.listAll(root)).map((e) => e.path).sort()).toEqual(['notes', `notes/${NFC_NAME}`]);
    expect((await ops.list(root, 'notes')).map((e) => e.path)).toEqual([`notes/${NFC_NAME}`]);
    expect(await ops.readText(root, `notes/${NFC_NAME}`)).toBe('nfc');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('notes');
    expect(lines[0]).not.toContain('caf');
  });

  it('does not follow a matched NFD symlink out of the vault', async () => {
    const outside = tempDir('tessera-nfd-outside-');
    fs.writeFileSync(path.join(outside, 'secret.md'), 's');
    fs.symlinkSync(path.join(outside, 'secret.md'), disk(NFD_NAME));
    await expect(ops.readText(root, NFC_NAME)).rejects.toThrow(/EACCES/);
    // The entry itself can still be removed, which unlinks the link and spares the target.
    await ops.remove(root, NFC_NAME);
    expect(fs.existsSync(path.join(outside, 'secret.md'))).toBe(true);
    fs.rmSync(outside, { recursive: true, force: true });
  });
});
