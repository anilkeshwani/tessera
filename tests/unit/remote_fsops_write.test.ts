import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as ops from '../../electron/fsOps';
import { watchVault, type WatchStatus } from '../../electron/watcher';

const sha = (s: string | Buffer) => crypto.createHash('sha256').update(s).digest('hex');

let root: string;
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(process.env.TMPDIR ?? os.tmpdir(), 'tessera-write-')));
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('writeChecked', () => {
  it('accepts a matching stat and refuses a changed or missing file', async () => {
    const first = await ops.writeChecked(root, 'a.md', 'one', { hash: true });
    expect(first).toMatchObject({ written: true, hash: sha('one') });
    await ops.writeAtomic(root, 'a.md', 'two', { ifMatch: first.stat });
    expect(fs.readFileSync(path.join(root, 'a.md'), 'utf8')).toBe('two');
    await expect(ops.writeAtomic(root, 'a.md', 'three', { ifMatch: first.stat })).rejects.toThrow(/^ECONFLICT/);
    await expect(ops.writeAtomic(root, 'b.md', 'x', { ifMatch: { mtime: 0, size: 0 } })).rejects.toThrow(/^ECONFLICT/);
    expect(fs.existsSync(path.join(root, 'b.md'))).toBe(false);
    expect(fs.readdirSync(root)).toEqual(['a.md']);
  });

  it('treats null and absent ifMatch as no check', async () => {
    await ops.writeAtomic(root, 'a.md', 'one');
    await ops.writeAtomic(root, 'a.md', 'two', { ifMatch: null });
    await ops.writeAtomic(root, 'a.md', 'three', {});
    expect(fs.readFileSync(path.join(root, 'a.md'), 'utf8')).toBe('three');
  });

  it('accepts a touched file whose bytes still hash to what was loaded', async () => {
    const first = await ops.writeChecked(root, 'a.md', 'loaded', { hash: true });
    fs.utimesSync(path.join(root, 'a.md'), new Date(), new Date(first.stat.mtime + 9000));
    await ops.writeAtomic(root, 'a.md', 'edited', { ifMatch: { ...first.stat, hash: first.hash! } });
    expect(fs.readFileSync(path.join(root, 'a.md'), 'utf8')).toBe('edited');
  });

  it('turns a retried identical write into a no-op, with and without ifMatch', async () => {
    const first = await ops.writeChecked(root, 'a.md', 'same bytes', { hash: true });
    const ino = fs.statSync(path.join(root, 'a.md')).ino;
    const stale = { mtime: first.stat.mtime - 5000, size: 3 };
    expect(await ops.writeChecked(root, 'a.md', 'same bytes', { ifMatch: stale })).toMatchObject({ written: false, hash: first.hash });
    expect(await ops.writeChecked(root, 'a.md', 'same bytes', { skipIfSame: true })).toMatchObject({ written: false });
    expect(fs.statSync(path.join(root, 'a.md')).ino).toBe(ino);
    // Without skipIfSame, local callers keep today's behavior and always write.
    expect(await ops.writeChecked(root, 'a.md', 'same bytes')).toMatchObject({ written: true });
    expect(fs.readdirSync(root)).toEqual(['a.md']);
  });

  it('keeps the mode bits of the file it replaces', async () => {
    const file = path.join(root, 'script.sh');
    fs.writeFileSync(file, '#!/bin/sh\n');
    fs.chmodSync(file, 0o751);
    await ops.writeAtomic(root, 'script.sh', '#!/bin/sh\necho hi\n');
    expect(fs.statSync(file).mode & 0o7777).toBe(0o751);
  });

  it('writes in place when the file has other hard links', async () => {
    const file = path.join(root, 'a.md');
    fs.writeFileSync(file, 'original longer content');
    fs.linkSync(file, path.join(root, 'twin.md'));
    const ino = fs.statSync(file).ino;
    const st = await ops.writeAtomic(root, 'a.md', 'new', { fsync: true });
    expect(st.size).toBe(3);
    expect(fs.statSync(file).ino).toBe(ino);
    expect(fs.readFileSync(path.join(root, 'twin.md'), 'utf8')).toBe('new');
    expect(fs.readdirSync(root).sort()).toEqual(['a.md', 'twin.md']);
  });

  it('writes with fsync and streams an async iterable source', async () => {
    const data = crypto.randomBytes(3 * 1024 * 1024);
    async function* parts() {
      for (let i = 0; i < data.length; i += 100_000) yield data.subarray(i, i + 100_000);
    }
    const out = await ops.writeChecked(root, 'deep/big.bin', parts(), { fsync: true, hash: true });
    expect(out.hash).toBe(sha(data));
    expect(fs.readFileSync(path.join(root, 'deep/big.bin')).equals(data)).toBe(true);
    expect(fs.readdirSync(path.join(root, 'deep'))).toEqual(['big.bin']);
  });

  it('reads text with the stat of the same handle', async () => {
    const st = await ops.writeAtomic(root, 'a.md', 'text');
    expect(await ops.readTextWithStat(root, 'a.md')).toEqual({ text: 'text', stat: st });
    expect(await ops.readTextManyWithStat(root, ['a.md', 'missing.md'])).toEqual([{ text: 'text', stat: st }, null]);
  });

  it('hashes large buffers and files the same as one-shot hashing', async () => {
    const data = crypto.randomBytes(2_500_000);
    expect(await ops.sha256Buffer(data)).toBe(sha(data));
    fs.writeFileSync(path.join(root, 'x'), data);
    expect(await ops.sha256File(path.join(root, 'x'))).toBe(sha(data));
  });
});

describe('watchVault status', () => {
  it('reports failed when the folder cannot be watched', () => {
    const seen: WatchStatus[] = [];
    const stop = watchVault(path.join(root, 'missing'), () => {}, 50, [], (s) => seen.push(s));
    stop();
    expect(seen).toEqual([expect.objectContaining({ state: 'failed', reason: expect.stringContaining('ENOENT') })]);
  });

  it('reports degraded when the watch limit is hit and failed on other errors', () => {
    const fake = Object.assign(new EventEmitter(), { close: () => {} });
    vi.spyOn(fs, 'watch').mockReturnValue(fake as unknown as fs.FSWatcher);
    const seen: WatchStatus[] = [];
    const stop = watchVault(root, () => {}, 50, [], (s) => seen.push(s));
    fake.emit('error', Object.assign(new Error('no space'), { code: 'ENOSPC' }));
    fake.emit('error', Object.assign(new Error('boom'), { code: 'EIO' }));
    stop();
    fake.emit('error', Object.assign(new Error('after stop'), { code: 'EIO' }));
    expect(seen.map((s) => s.state)).toEqual(['ok', 'degraded', 'failed']);
    expect(seen[1].reason).toContain('ENOSPC');
  });

  it('keeps working for callers that pass no status callback', () => {
    const stop = watchVault(path.join(root, 'missing'), () => {});
    stop();
  });
});
