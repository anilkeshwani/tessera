import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { readSshConfigHosts } from '../../electron/remote/manager';
import { tempDir } from './remote_testkit';

vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: () => null },
  shell: { trashItem: async () => {} },
  net: { fetch: async () => new Response('ok') },
  safeStorage: { isAsyncEncryptionAvailable: async () => false, getSelectedStorageBackend: () => 'basic_text' },
}));

const { registerGitIpc } = await import('../../electron/git');
const { registerSyncIpc } = await import('../../electron/net');

type Fn = (e: unknown, ...a: unknown[]) => unknown;

function channels() {
  const map = new Map<string, Fn>();
  const handle = ((ch: string, fn: Fn) => map.set(ch, fn)) as never;
  const call = async (ch: string, e: unknown, ...a: unknown[]) => map.get(ch)!(e, ...a);
  return { handle, call };
}

describe('Git IPC routing', () => {
  it('sends Git calls for remote vaults to the remote backend and keeps the local path for others', async () => {
    const { handle, call } = channels();
    const watchers = new Map<string, () => void>();
    const calls: unknown[][] = [];
    const stops: string[] = [];
    registerGitIpc({
      handle,
      vaultPath: (id) => {
        throw new Error(`ENOENT: no local folder for ${String(id)}`);
      },
      chooseFolder: async () => null,
      watchers,
      remote: {
        isRemote: (id) => id === 'remote-1',
        call: async (_e, id, method, args) => {
          calls.push([id, method, args]);
          return { method };
        },
        watch: (e, id) => () => stops.push(`${(e as { sender: { id: number } }).sender.id}:${id}`),
      },
    });
    const e = { sender: { id: 7, isDestroyed: () => false, send: () => {} } };
    expect(await call('git:status', e, 'remote-1')).toEqual({ method: 'status' });
    expect(await call('git:commit', e, 'remote-1', { message: 'm' })).toEqual({ method: 'commit' });
    expect(await call('git:stage', e, 'remote-1', ['a.md'])).toEqual({ method: 'stage' });
    expect(calls).toEqual([['remote-1', 'status', []], ['remote-1', 'commit', [{ message: 'm' }]], ['remote-1', 'stage', [['a.md']]]]);
    // git:status starts the window's change notices in the shared watcher table.
    await new Promise((r) => setTimeout(r, 0));
    expect([...watchers.keys()]).toEqual(['7:git:remote-1']);
    watchers.get('7:git:remote-1')!();
    expect(stops).toEqual(['7:remote-1']);
    // A local vault still goes through GitService, whose errors keep the GitErrorInfo shape.
    const local = await call('git:repo-info', e, 'local-1').catch((err) => err as Error);
    expect(JSON.parse((local as Error).message)).toMatchObject({ code: 'FAILED' });
  });
});

describe('sync IPC for remote vaults', () => {
  it('refuses every sync channel for a remote vault id', async () => {
    const dir = tempDir('tessera-sync-remote-');
    const { handle, call } = channels();
    registerSyncIpc(handle, dir, (id) => id === 'remote-vault-1');
    for (const [ch, args] of [
      ['sync:set-credentials', ['remote-vault-1', 'https://github.com/me/n.git', 'me', 'tok', false]],
      ['sync:credentials-info', ['remote-vault-1']],
      ['sync:clear-credentials', ['remote-vault-1']],
      ['sync:request', ['remote-vault-1', { url: 'https://github.com/me/n.git/info/refs' }]],
    ] as const) {
      await expect(call(ch, {}, ...args)).rejects.toThrow(/^ENOTSUP/);
    }
    expect(await call('sync:credentials-info', {}, 'local-vault-1')).toBeNull();
  });
});

describe('SSH config hosts', () => {
  it('returns aliases from a config file and nothing when it is missing', async () => {
    const dir = tempDir('tessera-sshcfg-');
    const file = path.join(dir, 'config');
    fs.writeFileSync(file, 'Host box\n  HostName 10.0.0.2\n  IdentityFile ~/.ssh/id_secret\nHost *.example\nHost other alias\n');
    expect(await readSshConfigHosts(file)).toEqual(['box', 'other', 'alias']);
    expect(await readSshConfigHosts(path.join(dir, 'missing'))).toEqual([]);
  });
});
