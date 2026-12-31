import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '@/core/app';
import { MemoryFS } from '@/core/fs/memory';
import { Vault } from '@/core/vault';
import { createConsentStore, createExclusion } from '@/features/agent/consent';
import { DEFAULT_CONSENT } from '@/features/agent/types';
import { memoryDeviceStore } from '@/features/customize/plugins/deviceStore';
import { rememberLockRoots } from '@/features/encryption/startupGuard';

const KEY = 'tessera:agent:v';
afterEach(() => vi.unstubAllGlobals());

describe('agent consent store', () => {
  it('starts with the defaults and saves per vault', () => {
    const device = memoryDeviceStore();
    const store = createConsentStore(device, 'v');
    expect(store.consent()).toEqual(DEFAULT_CONSENT);
    store.update({ mode: 'read-only', allowShell: true });
    expect(store.consent()).toMatchObject({ mode: 'read-only', allowShell: true });
    expect(createConsentStore(device, 'v').consent()).toEqual(store.consent());
    expect(createConsentStore(device, 'other').consent()).toEqual(DEFAULT_CONSENT);
  });

  it('validates each stored field on its own', () => {
    const device = memoryDeviceStore();
    device.set(KEY, JSON.stringify({ mode: 'yolo', exclude: ['A/', 'a', './B//c', 'x/../D', 3, '', '..'], allowShell: 'yes', allowWeb: false, sandboxShell: 0, cliPath: 'claude' }));
    expect(createConsentStore(device, 'v').consent()).toEqual({ mode: 'ask', exclude: ['A', 'B/c', 'D'], allowShell: false, allowWeb: false, sandboxShell: true, cliPath: '' });
    for (const bad of ['{', 'null', '[]', '"x"', '7']) {
      device.set(KEY, bad);
      expect(createConsentStore(device, 'v').consent()).toEqual(DEFAULT_CONSENT);
    }
  });

  it('keeps an exclusion another window saved', () => {
    const device = memoryDeviceStore();
    const [a, b] = [createConsentStore(device, 'v'), createConsentStore(device, 'v')];
    a.update({ exclude: ['Private'] });
    b.update({ mode: 'accept-edits' });
    expect(b.consent()).toMatchObject({ exclude: ['Private'], mode: 'accept-edits' });
  });

  it('follows a change another window saved until it is disposed', () => {
    const window = new EventTarget();
    vi.stubGlobal('window', window);
    const device = memoryDeviceStore();
    const store = createConsentStore(device, 'v');
    const change = (key: string | null, mode: string) => {
      device.set(KEY, JSON.stringify({ mode }));
      window.dispatchEvent(Object.assign(new Event('storage'), { key }));
      return store.consent().mode;
    };
    expect(change('other', 'read-only')).toBe('ask');
    expect(change(KEY, 'read-only')).toBe('read-only');
    expect(change(null, 'accept-edits')).toBe('accept-edits');
    store.dispose();
    expect(change(KEY, 'read-only')).toBe('accept-edits');
  });

  it('saves nothing without storage', () => {
    const set = vi.fn();
    const store = createConsentStore({ available: false, get: () => '{"mode":"accept-edits"}', set, remove: () => {} }, 'v');
    expect(store.available).toBe(false);
    expect(store.consent()).toEqual(DEFAULT_CONSENT);
    store.update({ exclude: ['Private'] });
    expect(store.consent().exclude).toEqual(['Private']);
    expect(set).not.toHaveBeenCalled();
  });
});

describe('agent exclusion', () => {
  async function setup() {
    const data = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) });
    const vault = new Vault(new MemoryFS('v', { 'Open.md': '', 'Ideas/Plan.md.age': '', 'Vault/In.md.age': '', 'Private/a.md': '' }));
    await vault.load();
    const consent = createConsentStore(memoryDeviceStore(), 'v');
    return { vault, consent, x: createExclusion({ vault } as unknown as App, consent) };
  }

  it('covers consent entries in any spelling and follows updates', async () => {
    const { consent, x } = await setup();
    expect(x.isExcluded('Private/a.md')).toBe(false);
    consent.update({ exclude: ['Private', 'Caf\u00e9'] });
    for (const p of ['Private', 'private/a.md', 'PRIVATE/b/c', 'Private./a.md', 'x/../Private/a.md', 'cafe\u0301/a.md']) expect(x.isExcluded(p), p).toBe(true);
    for (const p of ['Private2/a.md', 'Open.md', '']) expect(x.isExcluded(p), p).toBe(false);
  });

  it('covers locked folders, single locked notes and lock files', async () => {
    const { vault, consent, x } = await setup();
    consent.update({ exclude: ['Private'] });
    expect(x.isExcluded('Vault/plain.md')).toBe(false);
    rememberLockRoots(vault, ['Vault']);
    for (const p of ['vault/plain.md', 'Ideas/Plan.md.age', 'Ideas/plan.md.AGE', 'Ideas/.Plan.md.age.tessera-lock', '.tessera-key.age']) expect(x.isExcluded(p), p).toBe(true);
    expect(x.isExcluded('Ideas/Plan.md')).toBe(false);
    expect(x.paths()).toEqual(['Private', 'Vault']);
  });

  it('refuses links that lead outside, to excluded files or to locked notes', async () => {
    const { consent, x } = await setup();
    consent.update({ exclude: ['Private', 'Work/Secret'] });
    expect(x.isExcluded('Public.md')).toBe(false);
    x.setLinks([
      { path: 'Public.md', target: 'Private/Salary.md' },
      { path: 'assets', target: null },
      { path: 'locked.md', target: 'Ideas/Plan.md.age' },
      { path: 'w', target: 'Work' },
      { path: 'all', target: '' },
      { path: 'fine.md', target: 'Open.md' },
      { path: 'loop', target: 'loop/x' },
    ]);
    for (const p of ['Public.md', 'public.md', 'assets', 'Assets/.ssh/id', 'locked.md', 'w/Secret/a.md', 'all/Private/a.md', 'loop/y']) expect(x.isExcluded(p), p).toBe(true);
    for (const p of ['w/Open.md', 'all/Open.md', 'fine.md', 'assets2/a.md', 'Open.md', '']) expect(x.isExcluded(p), p).toBe(false);
    expect(x.paths()).toEqual(['Private', 'Work/Secret', 'Public.md', 'all/Private', 'all/Work/Secret', 'assets', 'locked.md', 'loop', 'w/Secret']);
    x.setLinks([]);
    expect(x.isExcluded('Public.md')).toBe(false);
  });

  it('follows an excluded entry that is a link or lies behind one', async () => {
    const { vault, consent, x } = await setup();
    consent.update({ exclude: ['Private', 'w/Sub'] });
    x.setLinks([{ path: 'Private', target: 'Vault2/Secret' }, { path: 'w', target: 'Work' }]);
    for (const p of ['Private/x.md', 'Vault2/Secret/x.md', 'vault2/secret', 'w/Sub/a.md', 'Work/Sub/a.md']) expect(x.isExcluded(p), p).toBe(true);
    for (const p of ['Vault2/x.md', 'Work/a.md', 'w/a.md']) expect(x.isExcluded(p), p).toBe(false);
    expect(x.paths()).toEqual(['Private', 'Vault2/Secret', 'w/Sub', 'Work/Sub']);
    consent.update({ exclude: ['w'] });
    expect(x.isExcluded('Work/a.md')).toBe(true);
    expect(x.isExcluded('Vault2/Secret/x.md')).toBe(false);
    rememberLockRoots(vault, ['Private']);
    expect(x.isExcluded('Vault2/Secret/x.md')).toBe(true);
    x.setLinks([]);
    expect(x.paths()).toEqual(['w', 'Private']);
  });

  it('names the links to excluded files that it cannot protect', async () => {
    const { consent, x } = await setup();
    expect([x.active(), x.unprotected()]).toEqual([false, []]);
    consent.update({ exclude: ['Private'] });
    expect(x.active()).toBe(true);
    x.setLinks([
      { path: 'Salary (1)', target: 'Private/pay' },
      { path: 'Out (1)', target: null },
      { path: 'Private/in (1)', target: 'Private/pay' },
      { path: 'Fine (1)', target: 'Open.md' },
      { path: 'ok', target: 'Private' },
    ]);
    expect(x.unprotected()).toEqual(['Salary (1)']);
    expect(x.paths()).toEqual(['Private', 'ok']);
    x.setLinks([{ path: 'aaa', target: null }, ...Array.from({ length: 500 }, (_, i) => ({ path: `l${String(i).padStart(3, '0')}`, target: 'Private' }))]);
    expect(x.paths()).toHaveLength(500);
    expect(x.unprotected()).toEqual(['l499']);
  });

  it('never adds a path the main process would refuse a start for', async () => {
    const { vault, consent, x } = await setup();
    await vault.create('A (1).md.age', '');
    consent.update({ exclude: ['Private', 'Odd (1)'] });
    expect(x.paths()).toEqual(['Private', 'Odd (1)']);
    expect(x.isExcluded('A (1).md.age')).toBe(true);
    x.setLinks([{ path: 'Out (1)', target: null }, ...Array.from({ length: 510 }, (_, i) => ({ path: `l${i}`, target: null }))]);
    expect(x.paths()).toHaveLength(500);
    expect(x.paths()).not.toContain('Out (1)');
    expect(x.isExcluded('Out (1)/a.md')).toBe(true);
  });

  it('treats an empty root as the whole vault and ignores broken storage', async () => {
    const { vault, x } = await setup();
    rememberLockRoots(vault, ['']);
    expect(x.isExcluded('Open.md')).toBe(true);
    expect(x.isExcluded('')).toBe(true);
    localStorage.setItem(`tessera-encryption-roots:${vault.cacheName}`, '{');
    expect(x.isExcluded('Open.md')).toBe(false);
    vi.unstubAllGlobals();
    expect(x.isExcluded('Open.md')).toBe(false);
  });
});
