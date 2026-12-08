// @vitest-environment happy-dom
import { createRoot } from 'solid-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from '@/core/app';
import { MemoryFS } from '@/core/fs/memory';
import { Vault } from '@/core/vault';
import { createConflictCopy, MAX_COPY_NAMES } from '@/core/remote/conflictCopy';
import { idbJournalStore } from '@/core/remote/pendingJournal';
import { DocRegistry, editorConflictPath } from '@/editor/doc/registry';
import { CanvasController } from '@/features/canvas/controller';
import { BASE, installNative, journalRecords, newVaultId, remoteApp } from './remote_editor_fakes';

const cleanups: (() => void)[] = [];
beforeEach(() => {
  // The copy name carries the minute; a fixed clock keeps it known.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 11, 3, 14, 5));
});
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
  vi.useRealTimers();
});

const STAMP = '(conflict 2026-12-03 1405)';
const EXISTING = 'A file the server already has, unknown to this window.\n';

describe('conflict copies never overwrite a server file', () => {
  it('the editor picks the next name when the server has the first one', async () => {
    const native = installNative('connected');
    const id = newVaultId();
    const env = await remoteApp(id, { 'n.md': BASE });
    const docs = new DocRegistry(env.app);
    cleanups.push(() => docs.dispose(), () => native.uninstall());
    const m = docs.acquire('n.md');
    await m.loaded;
    await env.fs.server(`n ${STAMP}.md`, EXISTING);
    const at = m.text().indexOf('First paragraph.');
    m.replace(at, at + 'First paragraph.'.length, 'First paragraph, local.');
    const remote = BASE.replace('First paragraph.', 'First paragraph, remote.');
    env.fs.beforeWrite = async () => {
      env.fs.beforeWrite = undefined;
      await env.fs.server('n.md', remote);
    };
    await m.flush();
    expect(await env.fs.serverText(`n ${STAMP}.md`)).toBe(EXISTING);
    expect(await env.fs.serverText(`n ${STAMP} 2.md`)).toBe(remote);
    expect(await env.fs.serverText('n.md')).toBe(m.text());
    expect(m.dirty).toBe(false);
  });

  it('the journal replay picks the next name when the server has the first one', async () => {
    const id = newVaultId();
    const offline = BASE.replace('First paragraph.', 'First paragraph, offline.');
    await idbJournalStore(id).put({ path: 'n.md', text: offline, baseText: BASE, baseStat: null, savedAt: 1 });
    const native = installNative('connected');
    const remote = BASE.replace('First paragraph.', 'First paragraph, remote.');
    const env = await remoteApp(id, { 'n.md': remote });
    await env.fs.server(`n ${STAMP}.md`, EXISTING);
    const docs = new DocRegistry(env.app);
    cleanups.push(() => docs.dispose(), () => native.uninstall());
    await vi.waitFor(async () => expect(await journalRecords(id)).toEqual([]));
    expect(await env.fs.serverText(`n ${STAMP}.md`)).toBe(EXISTING);
    expect(await env.fs.serverText(`n ${STAMP} 2.md`)).toBe(offline);
    expect(await env.fs.serverText('n.md')).toBe(remote);
  });

  it('the canvas picks the next name when the server has the first one', async () => {
    const native = installNative('connected');
    const env = await remoteApp(newVaultId(), { 'c.canvas': '{"nodes":[],"edges":[]}' });
    const app = { ...env.app, settings: { data: () => ({}) } } as unknown as App;
    const c = createRoot((dispose) => {
      cleanups.push(dispose);
      return new CanvasController(app, 'c.canvas');
    });
    cleanups.push(() => c.dispose(), () => native.uninstall());
    await c.load();
    const node = (nid: string) => ({ id: nid, type: 'text', text: nid, x: 0, y: 0, width: 100, height: 60 });
    const remote = JSON.stringify({ nodes: [node('remote')], edges: [] });
    await env.fs.server('c.canvas', remote);
    await env.fs.server(`c ${STAMP}.canvas`, EXISTING);
    c.commit({ nodes: [node('local')], edges: [] } as never);
    await c.flush();
    expect(await env.fs.serverText(`c ${STAMP}.canvas`)).toBe(EXISTING);
    expect(await env.fs.serverText(`c ${STAMP} 2.canvas`)).toBe(remote);
    expect(JSON.parse(await env.fs.serverText('c.canvas')).nodes.map((n: { id: string }) => n.id)).toEqual(['local']);
  });
});

describe('createConflictCopy', () => {
  it('gives up after a bounded number of names and keeps every server file', async () => {
    const env = await remoteApp(newVaultId(), {});
    const pick = (exists: (p: string) => boolean) => editorConflictPath('n.md', new Date(), exists);
    const names: string[] = [];
    for (let i = 0; i < MAX_COPY_NAMES; i++) {
      const name = pick((p) => names.includes(p));
      names.push(name);
      await env.fs.server(name, `taken ${i}\n`);
    }
    const err = await createConflictCopy(env.vault, pick, 'mine\n').then(() => null, (e: Error) => e);
    expect(err?.message).toContain('ECONFLICT');
    expect(env.fs.writeAttempts).toHaveLength(MAX_COPY_NAMES);
    for (const [i, n] of names.entries()) expect(await env.fs.serverText(n)).toBe(`taken ${i}\n`);
  });

  it('creates at the first free name on a local vault without an expectation', async () => {
    const vault = new Vault(new MemoryFS('local', { [`n ${STAMP}.md`]: EXISTING }));
    await vault.load();
    const path = await createConflictCopy(vault, (exists) => editorConflictPath('n.md', new Date(), exists), 'mine\n');
    expect(path).toBe(`n ${STAMP} 2.md`);
    expect(await vault.read(path)).toBe('mine\n');
  });
});
