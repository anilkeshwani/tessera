import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryFS } from '@/core/fs/memory';
import { takeStash } from '@/core/pagehideStash';
import { SettingsStore } from '@/core/settings';
import { dropStash, dropVaultStashes, stashKey } from '@/core/stashKey';

const set = (s: SettingsStore, v: number) => (s.set as (...a: unknown[]) => void)('editor', 'tabSize', v);

describe('SettingsStore dirty tracking', () => {
  it('stays dirty while the write is in flight', async () => {
    const fs = new MemoryFS('v');
    const s = new SettingsStore(fs);
    await s.load();
    fs.writeText = () => new Promise(() => {});
    set(s, 7);
    void s.flush();
    expect(s.isDirty()).toBe(true);
  });

  it('stays dirty after a failed write and a later flush saves it', async () => {
    const fs = new MemoryFS('v');
    const s = new SettingsStore(fs);
    await s.load();
    const write = fs.writeText.bind(fs);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    fs.writeText = () => Promise.reject(new Error('disk full'));
    set(s, 7);
    await s.flush();
    expect(s.isDirty()).toBe(true);
    fs.writeText = write;
    await s.flush();
    expect(s.isDirty()).toBe(false);
    expect(JSON.parse(await fs.readText('.tessera/settings.json')).editor.tabSize).toBe(7);
  });

  it('a change made during a write keeps the store dirty', async () => {
    const fs = new MemoryFS('v');
    const s = new SettingsStore(fs);
    await s.load();
    const write = fs.writeText.bind(fs);
    let release!: () => void;
    fs.writeText = async (p: string, d: string) => {
      await new Promise<void>((r) => (release = r));
      return write(p, d);
    };
    set(s, 7);
    const flushing = s.flush();
    set(s, 8);
    release();
    await flushing;
    expect(s.isDirty()).toBe(true);
  });
});

describe('stash helpers', () => {
  let data: Map<string, string>;
  beforeEach(() => {
    data = new Map();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
      key: (i: number) => [...data.keys()][i] ?? null,
      get length() {
        return data.size;
      },
    });
    // Object.keys(localStorage) must list the stored keys.
    vi.stubGlobal('localStorage', new Proxy(globalThis.localStorage, { ownKeys: () => [...data.keys()], getOwnPropertyDescriptor: (_t, k) => (data.has(k as string) ? { enumerable: true, configurable: true, value: data.get(k as string) } : undefined) }));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('keys by the registry id and has no key without one', () => {
    expect(stashKey('settings', { kind: 'opfs', vaultId: 'demo-ab12' }, 'f.json')).toBe('tessera:settings-stash:opfs:demo-ab12:f.json');
    expect(stashKey('layout', { kind: 'memory', name: 'x' }, 'f.json')).toBeNull();
  });

  it('keeps a used stash and removes a stale one', () => {
    data.set('k', JSON.stringify({ t: 100, v: { a: 1 } }));
    expect(takeStash('k', 50, () => true)).toEqual({ a: 1 });
    expect(data.has('k')).toBe(true);
    expect(takeStash('k', 200, () => true)).toBeNull();
    expect(data.has('k')).toBe(false);
  });

  it('drops one stash, or every stash of a vault id', () => {
    for (const k of ['tessera:settings-stash:opfs:a-1:s.json', 'tessera:layout-stash:opfs:a-1:w.json', 'tessera:layout-stash:opfs:a-10:w.json', 'tessera:layout-stash:opfs:b-1:w.json', 'other']) data.set(k, '{}');
    dropVaultStashes('a-1');
    expect([...data.keys()].sort()).toEqual(['other', 'tessera:layout-stash:opfs:a-10:w.json', 'tessera:layout-stash:opfs:b-1:w.json']);
    dropStash('other');
    expect(data.has('other')).toBe(false);
  });
});
