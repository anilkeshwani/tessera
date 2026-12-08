// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryFS } from '@/core/fs/memory';
import { Vault } from '@/core/vault';
import type { App } from '@/core/app';
import { DocRegistry, MAX_CONFLICT_RETRIES } from '@/editor/doc/registry';
import { fsErrorCode } from '@/core/remote/fsErrorCode';
import { pendingChanges } from '@/core/remote/pendingCount';
import { BASE, installNative, ipcError, journalRecords, newVaultId, remoteApp } from './remote_editor_fakes';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});

async function open(files: Record<string, string>, path = 'n.md') {
  const native = installNative('connected');
  const id = newVaultId();
  const env = await remoteApp(id, files);
  const docs = new DocRegistry(env.app);
  cleanups.push(() => docs.dispose(), () => native.uninstall());
  const m = docs.acquire(path);
  await m.loaded;
  return { ...env, id, docs, m, native };
}

const edit = (m: { text(): string; replace(from: number, to: number, insert: string): void }, find: string, insert: string) => {
  const at = m.text().indexOf(find);
  m.replace(at, at + find.length, insert);
};

describe('fsErrorCode', () => {
  it('reads codes from IPC-wrapped messages and from .code', () => {
    expect(fsErrorCode(ipcError('ECONFLICT', 'a.md changed'))).toBe('ECONFLICT');
    expect(fsErrorCode(new Error("Error invoking remote method 'x': Error: EDISCONNECTED: host is offline"))).toBe('EDISCONNECTED');
    expect(fsErrorCode(new Error('ETIMEDOUT: fs.write timed out after 60000 ms'))).toBe('ETIMEDOUT');
    expect(fsErrorCode(Object.assign(new Error('x'), { code: 'ENOENT' }))).toBe('ENOENT');
    expect(fsErrorCode(new Error('Error: something else'))).toBeNull();
  });
});

describe('remote save conflicts', () => {
  it('merges non-overlapping server and local edits and saves', async () => {
    const { m, fs, notices } = await open({ 'n.md': BASE });
    edit(m, 'First paragraph.', 'First paragraph, local.');
    // The server changes after the pre-write read, so only the write's ifMatch catches it.
    fs.beforeWrite = async () => {
      fs.beforeWrite = undefined;
      await fs.server('n.md', BASE.replace('Second paragraph.', 'Second paragraph, remote.'));
    };
    await m.flush();
    const merged = '# Title\n\nFirst paragraph, local.\n\nSecond paragraph, remote.\n';
    expect(await fs.serverText('n.md')).toBe(merged);
    expect(m.text()).toBe(merged);
    expect(m.dirty).toBe(false);
    expect(notices).toEqual([]);
  });

  it('keeps the server text verbatim in a conflict copy when edits overlap', async () => {
    const { m, fs, vault, notices } = await open({ 'n.md': BASE });
    edit(m, 'First paragraph.', 'First paragraph, local.');
    const remote = BASE.replace('First paragraph.', 'First paragraph, remote.');
    fs.beforeWrite = async () => {
      fs.beforeWrite = undefined;
      await fs.server('n.md', remote);
    };
    await m.flush();
    const copies = vault.files().filter((f) => f.path.includes('(conflict '));
    expect(copies).toHaveLength(1);
    expect(await fs.serverText(copies[0].path)).toBe(remote);
    expect(await fs.serverText('n.md')).toBe(m.text());
    expect(m.text()).toContain('First paragraph, local.');
    expect(m.dirty).toBe(false);
    expect(notices.some((n) => n.message.includes('changes overlap'))).toBe(true);
  });

  it('bounds the retries, keeps the edits dirty and journaled, and saves on the next edit', async () => {
    const { m, fs, app, id, notices } = await open({ 'n.md': `${BASE}\ncounter: 0\n` });
    edit(m, 'First paragraph.', 'First paragraph, local.');
    let n = 0;
    fs.beforeWrite = async () => {
      const cur = await fs.serverText('n.md');
      await fs.server('n.md', cur.replace(/counter: \d+/, `counter: ${++n}`));
    };
    fs.writeAttempts.length = 0;
    await m.flush();
    expect(fs.writeAttempts).toHaveLength(1 + MAX_CONFLICT_RETRIES);
    expect(m.dirty).toBe(true);
    expect(notices.filter((x) => x.kind === 'error')).toHaveLength(1);
    expect(pendingChanges(app)()).toBe(1);
    expect((await journalRecords(id))[0].text).toBe(m.text());

    fs.beforeWrite = undefined;
    edit(m, 'Second paragraph.', 'Second paragraph, later.');
    await m.flush();
    expect(m.dirty).toBe(false);
    expect(await fs.serverText('n.md')).toBe(m.text());
    expect(m.text()).toContain(`counter: ${n}`);
    expect(pendingChanges(app)()).toBe(0);
    expect(await journalRecords(id)).toEqual([]);
  });

  it('re-creates a note deleted on the server, as for a local delete under an open editor', async () => {
    const { m, fs, notices } = await open({ 'n.md': BASE });
    edit(m, 'First paragraph.', 'First paragraph, local.');
    fs.beforeWrite = async () => {
      fs.beforeWrite = undefined;
      await fs.mem.remove('n.md');
    };
    await m.flush();
    expect(await fs.serverText('n.md')).toBe(m.text());
    expect(m.dirty).toBe(false);
    expect(notices.some((n) => n.message.includes('was deleted outside Tessera'))).toBe(true);
  });

  it('treats a timed-out write that landed as saved instead of conflicting with itself', async () => {
    const { m, fs, vault } = await open({ 'n.md': BASE });
    edit(m, 'First paragraph.', 'First paragraph, local.');
    fs.beforeWrite = async (path, data) => {
      fs.beforeWrite = undefined;
      await fs.server(path, data);
      throw ipcError('ETIMEDOUT', 'fs.write timed out after 60000 ms');
    };
    await m.flush();
    expect(m.dirty).toBe(true);
    edit(m, 'Second paragraph.', 'Second paragraph, more.');
    await m.flush();
    expect(m.dirty).toBe(false);
    expect(await fs.serverText('n.md')).toBe(m.text());
    expect(vault.files().some((f) => f.path.includes('(conflict '))).toBe(false);
  });
});

describe('local vaults', () => {
  it('report a failed save as before and load no journal', async () => {
    const vault = new Vault(new MemoryFS('t', { 'n.md': BASE }));
    await vault.load();
    const notices: string[] = [];
    const app = { vault, ui: { notice: (msg: string) => notices.push(msg) } } as unknown as App;
    const docs = new DocRegistry(app);
    cleanups.push(() => docs.dispose());
    const m = docs.acquire('n.md');
    await m.loaded;
    const spy = vi.spyOn(vault, 'modify').mockRejectedValueOnce(new Error('EDISCONNECTED: not a remote error here'));
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    edit(m, 'First paragraph.', 'Changed.');
    await m.flush();
    expect(notices).toEqual(['Could not save "n.md": EDISCONNECTED: not a remote error here']);
    expect(m.dirty).toBe(true);
    expect((docs as unknown as { journal?: unknown }).journal).toBeUndefined();
    spy.mockRestore();
    err.mockRestore();
  });
});
