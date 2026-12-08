import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NativeVault, TesseraNative } from '../../src/platform/tesseraNative';

const calls: unknown[][] = [];
const record = (name: string) => (...args: unknown[]) => {
  calls.push([name, ...args]);
  return Promise.resolve(name === 'fs.readText' ? 'text' : null);
};

const LOCAL: NativeVault = { id: 'l1', name: 'Local', path: '/data/notes', lastOpened: 1 };
const REMOTE: NativeVault = { id: 'r1', name: 'notes', remote: { host: 'alice@box', path: '/home/alice/notes' }, lastOpened: 2 };

const fake = {
  platform: 'darwin',
  vaults: {
    list: async () => [LOCAL, REMOTE],
    get: async (id: string) => [LOCAL, REMOTE].find((v) => v.id === id) ?? null,
    markOpened: async () => {},
  },
  fs: new Proxy({}, { get: (_t, k) => (k === 'onEvents' ? () => () => {} : record(`fs.${String(k)}`)) }),
  remote: { add: async (host: string, path: string, name?: string) => ({ id: 'r2', name: name ?? 'x', remote: { host, path }, lastOpened: 0 }) },
} as unknown as TesseraNative;

const g = globalThis as unknown as { window?: unknown; location?: unknown };
beforeAll(() => {
  g.window = { tesseraNative: fake };
  g.location = { search: '' };
});
afterAll(() => {
  delete g.window;
  delete g.location;
});

describe('renderer bridge for remote vaults', () => {
  it('describes a remote vault as host:path and opens it as a RemoteFS', async () => {
    const { createElectronHost } = await import('../../src/platform/hosts/electron');
    const host = createElectronHost();
    const list = await host.list();
    expect(list.find((v) => v.id === 'r1')).toEqual({ id: 'r1', name: 'notes', location: 'alice@box:/home/alice/notes', locationIsPath: false, remote: true, lastOpened: 2 });
    expect(list.find((v) => v.id === 'l1')).toMatchObject({ location: '/data/notes', locationIsPath: true });

    const remote = await host.open('r1');
    expect(remote.kind).toBe('remote');
    expect(remote.absolutePath).toBeUndefined();
    expect(remote.systemTrash).toBeUndefined();
    expect((remote as { reveal?: unknown }).reveal).toBeUndefined();
    expect((remote as unknown as { vault: { id: string } }).vault.id).toBe('r1');
    expect(await remote.readText('a//b.md')).toBe('text');
    expect(calls.at(-1)).toEqual(['fs.readText', 'r1', 'a/b.md']);
    expect(await remote.resourceUrl('media/clip one.mp4')).toBe('vault://r1/media/clip%20one.mp4');

    const local = await host.open('l1');
    expect(local.kind).toBe('electron');
    expect(local.absolutePath?.('a.md')).toBe('/data/notes/a.md');
    expect(typeof local.systemTrash).toBe('function');

    expect(await host.addRemote?.('alice@box', '/srv/wiki', 'Wiki')).toMatchObject({ id: 'r2', location: 'alice@box:/srv/wiki', locationIsPath: false });
  });
});
