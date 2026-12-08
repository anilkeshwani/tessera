import fs from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { parseVaultRecord, remoteBaseName, VaultRegistry } from '../../electron/registry';
import { tempDir } from './remote_testkit';

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

function registryFile(content?: unknown): string {
  const dir = tempDir('tessera-registry-');
  dirs.push(dir);
  const file = path.join(dir, 'vaults.json');
  if (content !== undefined) fs.writeFileSync(file, JSON.stringify(content));
  return file;
}

describe('vault registry with remote records', () => {
  it('loads local and remote records and drops malformed ones', () => {
    const file = registryFile({
      lastOpenedId: 'r1',
      vaults: [
        { id: 'l1', name: 'Local', path: '/data/x/notes', lastOpened: 5 },
        { id: 'r1', name: 'Server notes', remote: { host: 'alice@box', path: '/home/alice/notes' }, lastOpened: 7 },
        { id: 'r2', name: 'With node', remote: { host: 'box', path: '/srv/n', nodePath: '/opt/node/bin/node' }, lastOpened: 0 },
        null,
        'nope',
        { id: 'bad1', name: 'no path' },
        { id: 'bad2', name: 'relative remote', remote: { host: 'box', path: 'notes' } },
        { id: 'bad3', name: 'empty host', remote: { host: '', path: '/a' } },
        { id: 'bad4', name: 'both shapes', path: '/a', remote: { host: 'box', path: '/a' } },
        { id: 'bad5', name: 'bad node', remote: { host: 'box', path: '/a', nodePath: 3 } },
        { id: 7, name: 'numeric id', path: '/a' },
        { id: 'bad6', remote: null },
      ],
    });
    const reg = new VaultRegistry(file);
    expect(reg.list().map((v) => v.id)).toEqual(['l1', 'r1', 'r2']);
    expect(reg.get('r1')).toEqual({ id: 'r1', name: 'Server notes', remote: { host: 'alice@box', path: '/home/alice/notes' }, lastOpened: 7 });
    expect(reg.get('r2')?.remote?.nodePath).toBe('/opt/node/bin/node');
    expect(reg.get('l1')).toMatchObject({ path: '/data/x/notes' });
    expect(reg.lastOpenedId()).toBe('r1');
  });

  it('addRemote deduplicates on host and path and names the vault after the last segment', () => {
    const file = registryFile();
    const reg = new VaultRegistry(file);
    const a = reg.addRemote('alice@box', '/home/alice/notes/');
    expect(a.name).toBe('notes');
    expect(a.remote).toEqual({ host: 'alice@box', path: '/home/alice/notes' });
    expect(reg.addRemote('alice@box', '/home/alice/notes').id).toBe(a.id);
    expect(reg.addRemote('bob@box', '/home/alice/notes').id).not.toBe(a.id);
    const named = reg.addRemote('box', '/srv/wiki', 'Team wiki', '/usr/local/bin/node');
    expect(named).toMatchObject({ name: 'Team wiki', remote: { nodePath: '/usr/local/bin/node' } });
    // A local folder with the same path is a different vault.
    expect(reg.add('/home/alice/notes').id).not.toBe(a.id);
    const reloaded = new VaultRegistry(file);
    expect(reloaded.list()).toHaveLength(4);
    expect(reloaded.get(a.id)).toEqual(reg.get(a.id));
  });

  it('returns copies that cannot change the stored record', () => {
    const reg = new VaultRegistry(registryFile());
    const a = reg.addRemote('box', '/a/b');
    a.remote.path = '/elsewhere';
    expect(reg.get(a.id)?.remote?.path).toBe('/a/b');
  });

  it('parses single records and base names', () => {
    expect(parseVaultRecord({ id: 'x', name: 'n', path: '/p', lastOpened: 'soon' })).toEqual({ id: 'x', name: 'n', path: '/p', lastOpened: 0 });
    expect(parseVaultRecord({ id: '', path: '/p' })).toBeNull();
    expect(remoteBaseName('/home/a/notes')).toBe('notes');
    expect(remoteBaseName('/home/a/notes//')).toBe('notes');
    expect(remoteBaseName('/')).toBe('/');
  });
});
