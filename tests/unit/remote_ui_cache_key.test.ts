import { describe, expect, it } from 'vitest';
import { cacheNameFor, vaultCacheName } from '../../src/core/fs/cacheName';
import { MemoryFS } from '../../src/core/fs/memory';
import { Vault } from '../../src/core/vault';

describe('vault cache names', () => {
  it('keeps the plain name for a local vault so earlier caches stay valid', () => {
    expect(cacheNameFor('Notes')).toBe('Notes');
    expect(cacheNameFor('Notes', null)).toBe('Notes');
    expect(vaultCacheName({ kind: 'electron', name: 'Notes', vault: { id: 'abc' } })).toBe('Notes');
    expect(vaultCacheName({ kind: 'opfs', name: 'Notes' })).toBe('Notes');
  });

  it('keys a remote vault by its id', () => {
    expect(cacheNameFor('Notes', 'r1')).toBe('remote:r1');
    expect(vaultCacheName({ kind: 'remote', name: 'Notes', vault: { id: 'r1' } })).toBe('remote:r1');
  });

  it('separates a remote and a local vault with the same name, and two remote vaults with the same name', () => {
    const local = vaultCacheName({ kind: 'electron', name: 'Notes', vault: { id: 'l1' } });
    const a = vaultCacheName({ kind: 'remote', name: 'Notes', vault: { id: 'r1' } });
    const b = vaultCacheName({ kind: 'remote', name: 'Notes', vault: { id: 'r2' } });
    expect(new Set([local, a, b]).size).toBe(3);
  });

  it('falls back to the name when a remote file system exposes no id', () => {
    expect(vaultCacheName({ kind: 'remote', name: 'Notes' })).toBe('Notes');
  });

  it('is what Vault.cacheName returns', () => {
    expect(new Vault(new MemoryFS('Notes', {})).cacheName).toBe('Notes');
    const fake = Object.assign(new MemoryFS('Notes', {}), { kind: 'remote', vault: { id: 'r9' } });
    expect(new Vault(fake as never).cacheName).toBe('remote:r9');
  });
});
