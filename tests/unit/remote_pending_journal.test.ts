// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { DocRegistry } from '@/editor/doc/registry';
import { pendingChanges } from '@/core/remote/pendingCount';
import { idbJournalStore, type PendingJournal } from '@/core/remote/pendingJournal';
import { BASE, installNative, ipcError, journalRecords, newVaultId, remoteApp } from './remote_editor_fakes';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});

async function setup(files: Record<string, string>, opts: { state?: 'connected' | 'offline'; id?: string; cold?: boolean } = {}) {
  const native = installNative(opts.state ?? 'connected');
  const id = opts.id ?? newVaultId();
  const env = await remoteApp(id, files, opts.cold);
  if (opts.state === 'offline') env.fs.offline = true;
  const docs = new DocRegistry(env.app);
  cleanups.push(() => docs.dispose(), () => native.uninstall());
  const journal = (await (docs as unknown as { journal: Promise<PendingJournal | null> }).journal)!;
  const reconnect = async () => {
    env.fs.offline = false;
    native.set(id, 'connected');
    // The status change started the replay; wait for that one instead of queueing another.
    await (journal as unknown as { replaying: Promise<void> | null }).replaying;
  };
  const disconnect = () => {
    env.fs.offline = true;
    native.set(id, 'offline');
  };
  return { ...env, id, docs, native, journal, reconnect, disconnect };
}

const edit = (m: { text(): string; replace(from: number, to: number, insert: string): void }, find: string, insert: string) => {
  const at = m.text().indexOf(find);
  if (at < 0) throw new Error(`"${find}" not in the note`);
  m.replace(at, at + find.length, insert);
};

/** Edits a note offline and closes it, so only the journal holds the edits. */
async function editClosed(env: Awaited<ReturnType<typeof setup>>, path: string, find: string, insert: string) {
  const m = env.docs.acquire(path);
  await m.loaded;
  edit(m, find, insert);
  await m.flush();
  env.docs.release(m);
  await m.flush();
  await vi.waitFor(() => expect(env.docs.get(path)).toBeUndefined());
}

describe('offline journal', () => {
  it('journals a failed save and keeps the original base on the next save', async () => {
    const env = await setup({ 'n.md': BASE });
    const m = env.docs.acquire('n.md');
    await m.loaded;
    env.disconnect();
    edit(m, 'First paragraph.', 'First, offline.');
    await m.flush();
    expect(m.dirty).toBe(true);
    expect(env.notices).toEqual([]);
    let recs = await journalRecords(env.id);
    expect(recs).toHaveLength(1);
    expect(recs[0]).toMatchObject({ path: 'n.md', text: m.text(), baseText: BASE });
    expect(recs[0].baseStat?.size).toBe(BASE.length);
    expect(pendingChanges(env.app)()).toBe(1);

    edit(m, 'Second paragraph.', 'Second, offline.');
    await m.flush();
    recs = await journalRecords(env.id);
    expect(recs).toHaveLength(1);
    expect(recs[0]).toMatchObject({ text: m.text(), baseText: BASE });
  });

  it('replays an open note through its editor when the connection returns', async () => {
    const env = await setup({ 'n.md': BASE });
    const m = env.docs.acquire('n.md');
    await m.loaded;
    env.disconnect();
    edit(m, 'First paragraph.', 'First, offline.');
    await m.flush();
    await env.reconnect();
    expect(await env.fs.serverText('n.md')).toBe(m.text());
    expect(m.dirty).toBe(false);
    expect(await journalRecords(env.id)).toEqual([]);
    expect(pendingChanges(env.app)()).toBe(0);
  });

  it('writes a closed note when the server is unchanged', async () => {
    const env = await setup({ 'n.md': BASE });
    env.disconnect();
    await editClosed(env, 'n.md', 'First paragraph.', 'First, offline.');
    expect(await journalRecords(env.id)).toHaveLength(1);
    await env.reconnect();
    expect(await env.fs.serverText('n.md')).toBe(BASE.replace('First paragraph.', 'First, offline.'));
    expect(await journalRecords(env.id)).toEqual([]);
  });

  it('merges a closed note with a server change', async () => {
    const env = await setup({ 'n.md': BASE });
    env.disconnect();
    await editClosed(env, 'n.md', 'First paragraph.', 'First, offline.');
    await env.fs.server('n.md', BASE.replace('Second paragraph.', 'Second, remote.'));
    await env.reconnect();
    expect(await env.fs.serverText('n.md')).toBe('# Title\n\nFirst, offline.\n\nSecond, remote.\n');
    expect(await journalRecords(env.id)).toEqual([]);
    expect(env.notices).toEqual([]);
  });

  it('keeps the server file and saves the offline text as a conflict copy when edits overlap', async () => {
    const env = await setup({ 'dir/n.md': BASE });
    env.disconnect();
    await editClosed(env, 'dir/n.md', 'First paragraph.', 'First, offline.');
    const remote = BASE.replace('First paragraph.', 'First, remote.');
    await env.fs.server('dir/n.md', remote);
    await env.reconnect();
    expect(await env.fs.serverText('dir/n.md')).toBe(remote);
    const copy = env.vault.files().find((f) => f.path.startsWith('dir/n (conflict '));
    expect(copy).toBeDefined();
    expect(await env.fs.serverText(copy!.path)).toBe(BASE.replace('First paragraph.', 'First, offline.'));
    expect(env.notices.some((n) => n.message.includes('offline version was saved as'))).toBe(true);
    expect(await journalRecords(env.id)).toEqual([]);
  });

  it('merges a server change made between the replay read and its write, even after another read saw it', async () => {
    const env = await setup({ 'n.md': BASE });
    env.disconnect();
    await editClosed(env, 'n.md', 'First paragraph.', 'First, offline.');
    const remote = BASE.replace('Second paragraph.', 'Second, remote.');
    env.fs.beforeWrite = async () => {
      env.fs.beforeWrite = undefined;
      await env.fs.server('n.md', remote);
      await env.fs.readTextMany(['n.md']);
    };
    env.fs.expects.length = 0;
    await env.reconnect();
    expect(env.fs.expects[0]).toEqual({ hash: createHash('sha256').update(BASE).digest('hex') });
    expect(await env.fs.serverText('n.md')).toBe('# Title\n\nFirst, offline.\n\nSecond, remote.\n');
    expect(await journalRecords(env.id)).toEqual([]);
  });

  it('removes a record only after its write is confirmed', async () => {
    const env = await setup({ 'n.md': BASE });
    env.disconnect();
    await editClosed(env, 'n.md', 'First paragraph.', 'First, offline.');
    env.fs.beforeWrite = () => {
      env.fs.beforeWrite = undefined;
      throw ipcError('EACCES', 'permission denied');
    };
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await env.reconnect();
    err.mockRestore();
    expect(await env.fs.serverText('n.md')).toBe(BASE);
    expect(await journalRecords(env.id)).toHaveLength(1);
    expect(env.notices.some((n) => n.kind === 'error')).toBe(true);
    env.disconnect();
    await env.reconnect();
    expect(await env.fs.serverText('n.md')).toBe(BASE.replace('First paragraph.', 'First, offline.'));
    expect(await journalRecords(env.id)).toEqual([]);
  });

  it('keeps the record when another disconnect interrupts the replay', async () => {
    const env = await setup({ 'a.md': BASE, 'b.md': BASE });
    env.disconnect();
    await editClosed(env, 'a.md', 'First paragraph.', 'A, offline.');
    await editClosed(env, 'b.md', 'First paragraph.', 'B, offline.');
    env.fs.beforeWrite = () => {
      env.fs.beforeWrite = undefined;
      env.fs.offline = true;
    };
    await env.reconnect().catch(() => {});
    // reconnect() cleared `offline` before the write set it again.
    expect(await env.fs.serverText('a.md')).toBe(BASE);
    expect(await env.fs.serverText('b.md')).toBe(BASE);
    expect((await journalRecords(env.id)).map((r) => r.path)).toEqual(['a.md', 'b.md']);
    expect(pendingChanges(env.app)()).toBe(2);
    env.disconnect();
    await env.reconnect();
    expect(await env.fs.serverText('a.md')).toBe(BASE.replace('First paragraph.', 'A, offline.'));
    expect(await env.fs.serverText('b.md')).toBe(BASE.replace('First paragraph.', 'B, offline.'));
    expect(await journalRecords(env.id)).toEqual([]);
  });

  it('re-creates a journaled note that was deleted on the server', async () => {
    const env = await setup({ 'n.md': BASE });
    env.disconnect();
    await editClosed(env, 'n.md', 'First paragraph.', 'First, offline.');
    await env.fs.mem.remove('n.md');
    await env.reconnect();
    expect(await env.fs.serverText('n.md')).toBe(BASE.replace('First paragraph.', 'First, offline.'));
    expect(env.notices.some((n) => n.message.includes('re-created it'))).toBe(true);
    expect(await journalRecords(env.id)).toEqual([]);
  });

  it('moves a record with an in-app rename', async () => {
    const env = await setup({ 'n.md': BASE });
    env.disconnect();
    await editClosed(env, 'n.md', 'First paragraph.', 'First, offline.');
    env.fs.offline = false;
    await env.vault.rename('n.md', 'm.md');
    await vi.waitFor(async () => expect((await journalRecords(env.id)).map((r) => r.path)).toEqual(['m.md']));
    await env.reconnect();
    expect(await env.fs.serverText('m.md')).toBe(BASE.replace('First paragraph.', 'First, offline.'));
    expect(env.vault.get('n.md')).toBeUndefined();
  });
});

describe('journal records at vault open', () => {
  const seed = async (id: string) => {
    const store = idbJournalStore(id);
    await store.put({ path: 'open.md', text: BASE.replace('First paragraph.', 'Open, offline.'), baseText: BASE, baseStat: null, savedAt: 1 });
    await store.put({ path: 'closed.md', text: BASE.replace('First paragraph.', 'Closed, offline.'), baseText: BASE, baseStat: null, savedAt: 1 });
  };

  it('replays an open and a closed note when the vault opens connected', async () => {
    const id = newVaultId();
    await seed(id);
    const native = installNative('connected');
    const env = await remoteApp(id, { 'open.md': BASE, 'closed.md': BASE.replace('Second paragraph.', 'Second, remote.') });
    const docs = new DocRegistry(env.app);
    cleanups.push(() => docs.dispose(), () => native.uninstall());
    const m = docs.acquire('open.md');
    await m.loaded;
    await vi.waitFor(async () => expect(await journalRecords(id)).toEqual([]));
    expect(await env.fs.serverText('open.md')).toBe(BASE.replace('First paragraph.', 'Open, offline.'));
    expect(await env.fs.serverText('closed.md')).toBe('# Title\n\nClosed, offline.\n\nSecond, remote.\n');
    await vi.waitFor(() => expect(m.dirty).toBe(false));
    expect(m.text()).toBe(BASE.replace('First paragraph.', 'Open, offline.'));
  });

  it('opens a journaled note offline with its edits and keeps typing on top of them', async () => {
    const id = newVaultId();
    await seed(id);
    const env = await setup({ 'open.md': BASE, 'closed.md': BASE }, { state: 'offline', id, cold: true });
    const m = env.docs.acquire('open.md');
    await m.loaded;
    expect(m.loadError).toBeNull();
    expect(m.dirty).toBe(true);
    expect(m.text()).toBe(BASE.replace('First paragraph.', 'Open, offline.'));
    edit(m, 'Second paragraph.', 'Second, typed after restart.');
    await m.flush();
    const rec = (await journalRecords(id)).find((r) => r.path === 'open.md')!;
    expect(rec).toMatchObject({ text: m.text(), baseText: BASE });
    await env.fs.server('open.md', BASE.replace('# Title', '# Title, remote'));
    await env.reconnect();
    expect(await env.fs.serverText('open.md')).toBe('# Title, remote\n\nOpen, offline.\n\nSecond, typed after restart.\n');
    expect(await env.fs.serverText('closed.md')).toBe(BASE.replace('First paragraph.', 'Closed, offline.'));
    expect(await journalRecords(id)).toEqual([]);
    expect(m.dirty).toBe(false);
  });
});
