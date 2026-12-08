// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { MemoryFS } from '@/core/fs/memory';
import { MAX_PROCESS_RETRIES, Vault } from '@/core/vault';
import { undo } from '@/features/panes/shared/bulk/engine';
import { addToGitignore } from '@/features/git/actions';
import type { GitStoreImpl } from '@/features/git/store';
import type { App } from '@/core/app';
import { BASE, newVaultId, remoteApp } from './remote_editor_fakes';

const sha = (t: string) => createHash('sha256').update(t, 'utf8').digest('hex');
const tick = (t: string) => t.replace('- [ ] task', '- [x] task');
const WITH_TASK = `${BASE}\n- [ ] task\n`;

describe('Vault.process on a remote vault', () => {
  it('re-runs the transform on a server change made between its read and its write', async () => {
    const { vault, fs } = await remoteApp(newVaultId(), { 'n.md': WITH_TASK });
    const remote = WITH_TASK.replace('Second paragraph.', 'Second paragraph, remote.');
    // An indexer's read in the same window moves the per-window record to the new text, so only `expect` catches the change.
    fs.beforeWrite = async () => {
      fs.beforeWrite = undefined;
      await fs.server('n.md', remote);
      await fs.readTextMany(['n.md']);
    };
    const seen: string[] = [];
    const out = await vault.process('n.md', (t) => (seen.push(t), tick(t)));
    expect(fs.expects[0]).toEqual({ hash: sha(WITH_TASK) });
    expect(seen).toEqual([WITH_TASK, remote]);
    expect(out).toBe(tick(remote));
    expect(await fs.serverText('n.md')).toBe(tick(remote));
  });

  it('gives up with ECONFLICT after a bounded number of retries and keeps the server text', async () => {
    const { vault, fs } = await remoteApp(newVaultId(), { 'n.md': WITH_TASK });
    let n = 0;
    fs.beforeWrite = async () => {
      await fs.server('n.md', `${WITH_TASK}\nchange ${++n}\n`);
      await fs.readTextMany(['n.md']);
    };
    const err = await vault.process('n.md', tick).then(() => null, (e: Error) => e);
    expect(err?.message).toContain('ECONFLICT');
    expect(fs.writeAttempts).toHaveLength(1 + MAX_PROCESS_RETRIES);
    expect(await fs.serverText('n.md')).toBe(`${WITH_TASK}\nchange ${n}\n`);
  });

  it('creates exclusively, so a server file the index does not know is kept', async () => {
    const { vault, fs } = await remoteApp(newVaultId(), {});
    await fs.server('new.md', 'Made on the server.\n');
    const err = await vault.create('new.md', 'Made here.\n').then(() => null, (e: Error) => e);
    expect(err?.message).toContain('ECONFLICT');
    expect(fs.expects).toEqual([{ absent: true }]);
    expect(await fs.serverText('new.md')).toBe('Made on the server.\n');
  });
});

describe('bulk undo on a remote vault', () => {
  it('skips a note the server changed after the undo read it', async () => {
    const env = await remoteApp(newVaultId(), { 'n.md': tick(WITH_TASK) });
    const remote = tick(WITH_TASK).replace('First paragraph.', 'First paragraph, remote.');
    env.fs.beforeWrite = async () => {
      env.fs.beforeWrite = undefined;
      await env.fs.server('n.md', remote);
      await env.fs.readTextMany(['n.md']);
    };
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const r = await undo(env.app, [{ path: 'n.md', before: WITH_TASK, after: tick(WITH_TASK), viaDoc: false }]);
    expect(r).toEqual({ restored: 0, skipped: ['n.md'] });
    expect(await env.fs.serverText('n.md')).toBe(remote);
  });
});

describe('adding to .gitignore on a remote vault', () => {
  it('keeps a server change made after the read instead of overwriting it', async () => {
    const env = await remoteApp(newVaultId(), { '.gitignore': 'node_modules/\n' });
    env.fs.beforeWrite = async () => {
      env.fs.beforeWrite = undefined;
      await env.fs.server('.gitignore', 'node_modules/\ndist/\n');
      await env.fs.readTextMany(['.gitignore']);
    };
    const app = { ...env.app, fs: env.fs } as unknown as App;
    const store = { repo: () => ({ prefix: '' }), refresh: async () => {} } as unknown as GitStoreImpl;
    await addToGitignore(app, store, 'secret.md');
    expect(env.fs.expects[0]).toEqual({ hash: sha('node_modules/\n') });
    expect(await env.fs.serverText('.gitignore')).toBe('node_modules/\ndist/\n');
    expect(env.notices.some((n) => n.message.includes('Could not update .gitignore'))).toBe(true);
  });
});

describe('Vault.process on a local vault', () => {
  it('writes without an expectation', async () => {
    const fs = new MemoryFS('local', { 'n.md': WITH_TASK });
    const vault = new Vault(fs);
    await vault.load();
    const write = vi.spyOn(fs, 'writeText');
    await vault.process('n.md', tick);
    expect(write).toHaveBeenCalledExactlyOnceWith('n.md', tick(WITH_TASK), undefined);
    await vault.create('m.md', 'x');
    expect(write).toHaveBeenLastCalledWith('m.md', 'x', undefined);
  });
});
