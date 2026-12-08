// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryFS } from '@/core/fs/memory';
import { Vault } from '@/core/vault';
import type { App } from '@/core/app';
import { idbJournalStore } from '@/core/remote/pendingJournal';
import { DocRegistry, FLUSH_SAVE_WAIT, SAVE_STALL_DELAY } from '@/editor/doc/registry';
import { BASE, installNative, journalRecords, newVaultId, remoteApp } from './remote_editor_fakes';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});

async function open(files: Record<string, string>, state: 'connected' | 'connecting' = 'connected') {
  const native = installNative(state);
  const id = newVaultId();
  const env = await remoteApp(id, files);
  const docs = new DocRegistry(env.app);
  cleanups.push(() => docs.dispose(), () => native.uninstall());
  const m = docs.acquire('n.md');
  await m.loaded;
  return { ...env, id, docs, m, native };
}

const edit = (m: { text(): string; replace(from: number, to: number, insert: string): void }, find: string, insert: string) => {
  const at = m.text().indexOf(find);
  m.replace(at, at + find.length, insert);
};

/** Makes the next server write hang, as after a network drop, until `release` lets it through. */
function hangNextWrite(fs: { beforeWrite?: (path: string, data: string) => void | Promise<void> }) {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let started!: () => void;
  const begun = new Promise<void>((r) => (started = r));
  fs.beforeWrite = async () => {
    fs.beforeWrite = undefined;
    started();
    await gate;
  };
  return { begun, release };
}

const settled = (p: Promise<unknown>) => {
  let done = false;
  void p.then(() => (done = true), () => (done = true));
  return () => done;
};

describe('a remote save that hangs', () => {
  it('journals the latest text with the right base on a flush request, and the flush settles while the write hangs', async () => {
    const { m, fs, docs, id } = await open({ 'n.md': BASE });
    const hang = hangNextWrite(fs);
    edit(m, 'First paragraph.', 'First paragraph, sent.');
    const sent = m.text();
    void m.flush();
    await hang.begun;
    edit(m, 'Second paragraph.', 'Second paragraph, typed while the write hangs.');
    const t0 = Date.now();
    const flushed = docs.flushAll();
    await flushed;
    expect(Date.now() - t0).toBeLessThan(FLUSH_SAVE_WAIT + 500);
    const recs = await journalRecords(id);
    expect(recs).toHaveLength(1);
    expect(recs[0]).toMatchObject({ path: 'n.md', text: m.text(), baseText: BASE, sentText: sent });
    expect(await fs.serverText('n.md')).toBe(BASE);
    hang.release();
  });

  it('waits for the save on a flush request when the journal cannot keep the text', async () => {
    const { m, fs, docs } = await open({ 'n.md': BASE });
    const journal = await (docs as unknown as { journal: Promise<{ store: { put: () => Promise<void> } }> }).journal;
    journal.store.put = () => Promise.reject(new Error('QuotaExceededError'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const hang = hangNextWrite(fs);
    edit(m, 'First paragraph.', 'First paragraph, sent.');
    void m.flush();
    await hang.begun;
    const done = settled(docs.flushAll());
    await new Promise((r) => setTimeout(r, FLUSH_SAVE_WAIT + 300));
    expect(done()).toBe(false);
    hang.release();
    await vi.waitFor(() => expect(done()).toBe(true));
    expect(await fs.serverText('n.md')).toBe(m.text());
  });

  it('journals the text being written once the save has run longer than the stall delay', async () => {
    const { m, fs, id } = await open({ 'n.md': BASE });
    const hang = hangNextWrite(fs);
    edit(m, 'First paragraph.', 'First paragraph, sent.');
    void m.flush();
    await hang.begun;
    expect(await journalRecords(id)).toEqual([]);
    await vi.waitFor(async () => expect(await journalRecords(id)).toHaveLength(1), { timeout: SAVE_STALL_DELAY + 1000 });
    expect((await journalRecords(id))[0]).toMatchObject({ text: m.text(), baseText: BASE });
    // Edits made while it hangs reach the journal with the next debounced save, not per keystroke.
    edit(m, 'Second paragraph.', 'Second paragraph, later.');
    expect((await journalRecords(id))[0].text).not.toBe(m.text());
    void m.flush();
    await vi.waitFor(async () => expect((await journalRecords(id))[0].text).toBe(m.text()));
    hang.release();
  });

  it('removes the record when the write is confirmed and nothing was typed since', async () => {
    const { m, fs, docs, id } = await open({ 'n.md': BASE });
    const hang = hangNextWrite(fs);
    edit(m, 'First paragraph.', 'First paragraph, sent.');
    const saving = m.flush();
    await hang.begun;
    await docs.flushAll();
    expect(await journalRecords(id)).toHaveLength(1);
    hang.release();
    await saving;
    expect(m.dirty).toBe(false);
    expect(await fs.serverText('n.md')).toBe(m.text());
    expect(await journalRecords(id)).toEqual([]);
  });

  it('keeps edits typed during a confirmed write in the journal, based on the written text', async () => {
    const { m, fs, docs, id } = await open({ 'n.md': BASE });
    const hang = hangNextWrite(fs);
    edit(m, 'First paragraph.', 'First paragraph, sent.');
    const sent = m.text();
    const saving = m.flush();
    await hang.begun;
    edit(m, 'Second paragraph.', 'Second paragraph, typed meanwhile.');
    // The flush request queues a second save; hold it to look at the record between the two.
    const second = hangNextWrite(fs);
    await docs.flushAll();
    hang.release();
    await saving;
    await second.begun;
    expect(await fs.serverText('n.md')).toBe(sent);
    expect(m.dirty).toBe(true);
    const recs = await journalRecords(id);
    expect(recs).toHaveLength(1);
    expect(recs[0]).toMatchObject({ text: m.text(), baseText: sent });
    second.release();
    await m.flush();
    expect(await fs.serverText('n.md')).toBe(m.text());
    expect(await journalRecords(id)).toEqual([]);
  });

  it('journals before writing while the connection is not up', async () => {
    const { m, fs, id } = await open({ 'n.md': BASE }, 'connecting');
    const hang = hangNextWrite(fs);
    edit(m, 'First paragraph.', 'First paragraph, offline.');
    void m.flush();
    await hang.begun;
    expect((await journalRecords(id))[0]).toMatchObject({ text: m.text(), baseText: BASE });
    hang.release();
  });
});

describe('a journal record made while a write was in flight', () => {
  // The latest text changes the same line again, so a merge over the original base would conflict.
  const sent = BASE.replace('First paragraph.', 'First paragraph, sent.');
  const latest = BASE.replace('First paragraph.', 'First paragraph, sent and typed after.');

  it('replays the latest text when the server holds exactly the sent text', async () => {
    const id = newVaultId();
    await idbJournalStore(id).put({ path: 'n.md', text: latest, baseText: BASE, baseStat: null, sentText: sent, savedAt: 1 });
    const native = installNative('connected');
    const env = await remoteApp(id, { 'n.md': sent });
    const docs = new DocRegistry(env.app);
    cleanups.push(() => docs.dispose(), () => native.uninstall());
    await vi.waitFor(async () => expect(await journalRecords(id)).toEqual([]));
    expect(await env.fs.serverText('n.md')).toBe(latest);
    expect(env.vault.files().some((f) => f.path.includes('(conflict '))).toBe(false);
  });

  it('opens over a server that got the sent text and saves the latest text', async () => {
    const id = newVaultId();
    await idbJournalStore(id).put({ path: 'n.md', text: latest, baseText: BASE, baseStat: null, sentText: sent, savedAt: 1 });
    const native = installNative('offline');
    const env = await remoteApp(id, { 'n.md': sent });
    const docs = new DocRegistry(env.app);
    cleanups.push(() => docs.dispose(), () => native.uninstall());
    const m = docs.acquire('n.md');
    await m.loaded;
    expect(m.text()).toBe(latest);
    await m.flush();
    expect(await env.fs.serverText('n.md')).toBe(latest);
    expect(env.vault.files().some((f) => f.path.includes('(conflict '))).toBe(false);
  });
});

describe('local vaults', () => {
  it('wait for a hung save on a flush request and journal nothing', async () => {
    const fs = new MemoryFS('local', { 'n.md': BASE });
    const vault = new Vault(fs);
    await vault.load();
    const app = { vault, ui: { notice: () => {} } } as unknown as App;
    const docs = new DocRegistry(app);
    cleanups.push(() => docs.dispose());
    expect((docs as unknown as { journal?: unknown }).journal).toBeUndefined();
    const m = docs.acquire('n.md');
    await m.loaded;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const write = fs.writeText.bind(fs);
    fs.writeText = async (p: string, d: string) => {
      await gate;
      return write(p, d);
    };
    edit(m, 'First paragraph.', 'First paragraph, local.');
    void m.flush();
    const done = settled(docs.flushAll());
    await new Promise((r) => setTimeout(r, FLUSH_SAVE_WAIT + 300));
    expect(done()).toBe(false);
    release();
    await vi.waitFor(() => expect(done()).toBe(true));
    expect(await fs.readText('n.md')).toBe(m.text());
  });
});
