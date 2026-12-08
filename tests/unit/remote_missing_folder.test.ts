import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { FsEvent } from '../../src/core/fs/VaultFS';
import { RemoteStartError, type RemoteConnection } from '../../electron/remote/connection';
import type { WatchStatusInfo } from '../../electron/remote/protocol';
import { buildServerBundle, connect, makeHome, sleep, tempDir, until } from './remote_testkit';

const open: RemoteConnection[] = [];
afterEach(() => {
  for (const c of open.splice(0)) c.close();
});
beforeAll(async () => {
  await buildServerBundle();
});

type Strategy = 'folders' | 'recursive';

/** A vault with nested folders, opened with slow reconcile scans so that only the watches and the root check report. */
async function setup(strategy: Strategy, session: Record<string, unknown> = {}) {
  const vault = path.join(tempDir('tessera-vault-'), 'vault');
  fs.mkdirSync(path.join(vault, 'a/b/c'), { recursive: true });
  fs.writeFileSync(path.join(vault, 'top.md'), 'top');
  fs.writeFileSync(path.join(vault, 'a/one.md'), 'one');
  fs.writeFileSync(path.join(vault, 'a/b/two.md'), 'two');
  fs.writeFileSync(path.join(vault, 'a/b/c/three.md'), 'three');
  const c = await connect(vault, makeHome(), { session: { reconcileMs: 60_000, rootCheckMs: 100, watchStrategy: strategy, ...session } });
  open.push(c);
  const events: FsEvent[] = [];
  const statuses: WatchStatusInfo[] = [];
  c.onWatchStatus((s) => statuses.push(s));
  c.onFsEvents((evs) => events.push(...evs));
  await until(async () => (await c.serverInfo()).watch.state !== 'off', 5000, 'watch start');
  const seen = () => events.map((e) => `${e.type}:${e.path}`).sort();
  const has = (...wanted: string[]) => wanted.every((w) => seen().includes(w));
  return { c, vault, events, statuses, seen, has };
}

/**
 * Waits until a file made in `dir` raises a create event. A watch that was just made again needs a moment
 * before it reports (FSEvents under load most of all), so this writes a new file every 300 ms.
 */
async function watchedAgain(dir: string, rel: string, events: FsEvent[]): Promise<void> {
  events.length = 0;
  let i = 0;
  await until(() => {
    if (events.some((e) => e.type === 'create' && e.path.startsWith(`${rel}probe-`))) return true;
    if (i < 40) fs.writeFileSync(path.join(dir, `probe-${i++}.md`), 'probe');
    return sleep(290).then(() => false);
  }, 15_000, 'a create event from the new watch');
}

const codeOf = (p: Promise<unknown>) => p.then(() => 'ok', (e) => (e as { code?: string }).code ?? String(e));

describe.each(['folders', 'recursive'] as const)('folders deleted or moved on the server (%s watch)', (strategy) => {
  it('reports a deleted folder with everything in it', async () => {
    const { vault, has, seen } = await setup(strategy);
    fs.rmSync(path.join(vault, 'a'), { recursive: true });
    await until(() => has('delete:a', 'delete:a/one.md', 'delete:a/b', 'delete:a/b/two.md', 'delete:a/b/c', 'delete:a/b/c/three.md'), 5000, 'deletes of the tree');
    expect(seen().filter((e) => !e.startsWith('delete:a'))).toEqual([]);
  });

  it('reports a moved folder as deletes of the old tree and creates of the new one', async () => {
    const { c, vault, has, events } = await setup(strategy);
    fs.renameSync(path.join(vault, 'a'), path.join(vault, 'z'));
    await until(() => has('delete:a', 'delete:a/one.md', 'delete:a/b/c/three.md', 'create:z', 'create:z/one.md', 'create:z/b', 'create:z/b/two.md', 'create:z/b/c', 'create:z/b/c/three.md'), 5000, 'events of the move');
    expect((await c.listAll()).map((e) => e.path).sort()).toEqual(['top.md', 'z', 'z/b', 'z/b/c', 'z/b/c/three.md', 'z/b/two.md', 'z/one.md']);
    // A file made in the moved folder afterward is still watched.
    events.length = 0;
    fs.writeFileSync(path.join(vault, 'z/b/later.md'), 'later');
    await until(() => has('create:z/b/later.md'), 5000, 'create in the moved folder');
  });

  it('reports a folder moved in from outside with its contents', async () => {
    const { vault, has } = await setup(strategy);
    const outside = path.join(path.dirname(vault), 'outside');
    fs.mkdirSync(path.join(outside, 'deep'), { recursive: true });
    fs.writeFileSync(path.join(outside, 'deep/in.md'), 'in');
    fs.renameSync(outside, path.join(vault, 'arrived'));
    await until(() => has('create:arrived', 'create:arrived/deep', 'create:arrived/deep/in.md'), 5000, 'creates of the arrived tree');
  });
});

describe.each(['folders', 'recursive'] as const)('the vault folder itself goes away (%s watch)', (strategy) => {
  it.each(['deleted', 'moved'] as const)('says the folder is missing when it is %s, sends no deletes and never recreates it', async (how) => {
    const { c, vault, statuses, events } = await setup(strategy);
    if (how === 'deleted') fs.rmSync(vault, { recursive: true });
    else fs.renameSync(vault, `${vault}-moved`);
    await until(() => statuses.some((s) => s.missing), 5000, 'missing status');
    const last = statuses[statuses.length - 1];
    expect(last).toMatchObject({ state: 'failed', missing: true });
    expect(last.reason).toContain('does not exist on the server');
    expect((await c.serverInfo()).watch.missing).toBe(true);
    expect(c.state).toBe('connected');
    // A move sends nothing. A delete may report files that went before the folder did, never more.
    if (how === 'moved') expect(events).toEqual([]);
    expect(events.every((e) => e.type === 'delete')).toBe(true);

    // Every call fails the way a lost connection does, so callers keep their copy and queue their writes.
    expect(await codeOf(c.listAll())).toBe('EDISCONNECTED');
    expect(await codeOf(c.list(''))).toBe('EDISCONNECTED');
    expect(await codeOf(c.readText('top.md'))).toBe('EDISCONNECTED');
    expect(await codeOf(c.write('new.md', 'x'))).toBe('EDISCONNECTED');
    expect(await codeOf(c.write('a/new.md', 'x'))).toBe('EDISCONNECTED');
    expect(await codeOf(c.mkdir('made'))).toBe('EDISCONNECTED');
    await c.rescan();
    expect(fs.existsSync(vault)).toBe(false);
  });

  it('reports the differences when the folder comes back', async () => {
    const { c, vault, statuses, events, has, seen } = await setup(strategy);
    fs.renameSync(vault, `${vault}-moved`);
    await until(() => statuses.some((s) => s.missing), 5000, 'missing status');
    fs.rmSync(path.join(`${vault}-moved`, 'a/b'), { recursive: true });
    fs.writeFileSync(path.join(`${vault}-moved`, 'while-away.md'), 'new');
    expect(events).toEqual([]);
    fs.renameSync(`${vault}-moved`, vault);
    await until(() => statuses[statuses.length - 1].missing !== true && statuses[statuses.length - 1].state === 'ok', 5000, 'status ok again');
    await until(() => has('create:while-away.md', 'delete:a/b', 'delete:a/b/two.md', 'delete:a/b/c', 'delete:a/b/c/three.md'), 5000, 'differences');
    expect(seen().filter((e) => /top\.md|a\/one\.md|^delete:a$/.test(e))).toEqual([]);
    expect((await c.serverInfo()).watch).toEqual({ state: 'ok' });
    // Watching works again in the returned folder.
    await watchedAgain(path.join(vault, 'a'), 'a/', events);
    expect((await c.readText('top.md')).text).toBe('top');
  }, 30_000);

  it('follows a different folder that takes the path', async () => {
    const { vault, has, events } = await setup(strategy);
    const other = path.join(path.dirname(vault), 'other');
    fs.mkdirSync(other);
    fs.writeFileSync(path.join(other, 'fresh.md'), 'fresh');
    fs.renameSync(vault, `${vault}-old`);
    fs.renameSync(other, vault);
    await until(() => has('create:fresh.md', 'delete:top.md', 'delete:a', 'delete:a/one.md'), 5000, 'events of the swap');
    await watchedAgain(vault, '', events);
    // The old folder is no longer watched.
    events.length = 0;
    fs.writeFileSync(path.join(`${vault}-old`, 'stray.md'), 'stray');
    await sleep(600);
    expect(events.filter((e) => e.path === 'stray.md')).toEqual([]);
  }, 30_000);
});

it('never answers "nothing there" for a missing vault folder, and its status follows the folder without the timer', async () => {
  // No root timer: only the failed calls and the rescan can find out.
  const { c, vault, statuses, events } = await setup('folders', { rootCheckMs: 600_000 });
  fs.renameSync(vault, `${vault}-moved`);
  expect(await codeOf(c.stat('top.md'))).toBe('EDISCONNECTED');
  expect(await codeOf(c.readTextMany(['top.md', 'a/one.md']))).toBe('EDISCONNECTED');
  expect(await codeOf(c.list('a'))).toBe('EDISCONNECTED');
  await until(() => statuses.some((s) => s.missing), 3000, 'missing status');
  expect(events).toEqual([]);
  fs.renameSync(`${vault}-moved`, vault);
  await c.rescan();
  await until(() => statuses[statuses.length - 1].state === 'ok' && !statuses[statuses.length - 1].missing, 3000, 'status ok after the return');
  expect((await c.serverInfo()).watch).toEqual({ state: 'ok' });
  expect(await c.stat('top.md')).toMatchObject({ type: 'file' });
  expect(events).toEqual([]);
});

it('fails the start with kind vault and code ENOENT when the folder is missing', async () => {
  const root = path.join(tempDir('tessera-vault-'), 'nope');
  const err = await connect(root, makeHome()).then((c) => (c.close(), null), (e) => e);
  expect(err).toBeInstanceOf(RemoteStartError);
  expect(err).toMatchObject({ kind: 'vault', code: 'ENOENT' });
  expect(err.message).toContain('does not exist on the server');
  expect(fs.existsSync(root)).toBe(false);
});
