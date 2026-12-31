import { afterEach, describe, expect, it, vi } from 'vitest';
import { createComputed, createRoot } from 'solid-js';
import type { App } from '@/core/app';
import { MemoryFS } from '@/core/fs/memory';
import { Vault } from '@/core/vault';
import { createConsentStore, createExclusion, missingEntries } from '@/features/agent/consent';
import { DEFAULT_CONSENT } from '@/features/agent/types';
import { memoryDeviceStore } from '@/features/customize/plugins/deviceStore';
import { lockRootsKey, rememberLockRoots } from '@/features/encryption/startupGuard';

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

  it('keeps the exact names of exclusions', () => {
    const store = createConsentStore(memoryDeviceStore(), 'v');
    store.update({ exclude: [' Private.md', 'Private.md', 'private.md', 'End ', ' Private.md', ''] });
    expect(store.consent().exclude).toEqual([' Private.md', 'Private.md', 'private.md', 'End ']);
  });

  it('validates each stored field on its own', () => {
    const device = memoryDeviceStore();
    device.set(KEY, JSON.stringify({ mode: 'yolo', exclude: ['A/', 'a', './B//c', 'x/../D', 3, '', '..'], allowShell: 'yes', allowWeb: false, sandboxShell: 0, cliPaths: { claude: 'claude', codex: '/x/codex', other: '/x' } }));
    expect(createConsentStore(device, 'v').consent()).toEqual({ provider: 'claude', mode: 'ask', exclude: ['A', 'a', 'B/c', 'D'], allowShell: false, allowWeb: false, sandboxShell: true, cliPaths: { codex: '/x/codex' } });
    for (const provider of ['codex', 'codex-api', 'grok', 'claude'] as const) {
      createConsentStore(device, 'v').update({ provider });
      expect(createConsentStore(device, 'v').consent().provider).toBe(provider);
    }
    device.set(KEY, JSON.stringify({ provider: 'constructor' }));
    expect(createConsentStore(device, 'v').consent().provider).toBe('claude');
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

  it('gives a function the stored state, and saves nothing for null', () => {
    const device = memoryDeviceStore();
    const [a, b] = [createConsentStore(device, 'v'), createConsentStore(device, 'v')];
    a.update({ exclude: ['Private'] });
    b.update(({ exclude }) => ({ exclude: [...exclude, 'Other'] }));
    expect(b.consent().exclude).toEqual(['Private', 'Other']);
    const before = b.consent();
    b.update(() => null);
    expect(b.consent()).toBe(before);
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
      { path: 'fine.md', target: 'Open.md' },
      { path: 'loop', target: 'loop/x' },
    ]);
    for (const p of ['Public.md', 'public.md', 'assets', 'Assets/.ssh/id', 'locked.md', 'w/Secret/a.md', 'loop/y']) expect(x.isExcluded(p), p).toBe(true);
    for (const p of ['w/Open.md', 'fine.md', 'assets2/a.md', 'Open.md', '']) expect(x.isExcluded(p), p).toBe(false);
    expect(x.paths()).toEqual(['Private', 'Work/Secret', 'Public.md', 'assets', 'locked.md', 'loop', 'w/Secret']);
    x.setLinks([]);
    expect(x.isExcluded('Public.md')).toBe(false);
  });

  it('knows the names of what is excluded, also of links to it', async () => {
    const { vault, consent, x } = await setup();
    consent.update({ exclude: ['Areas/Private'] });
    expect(x.names()).toEqual(['private']);
    rememberLockRoots(vault, ['Vault']);
    x.setLinks([{ path: 'Pay', target: 'Areas/Private/Pay' }, { path: 'out', target: null }, { path: 'fine', target: 'Ideas' }]);
    expect(x.names()).toEqual(['private', 'vault', 'pay']);
  });

  it('goes up from where a link leads, as a shell does', async () => {
    const { consent, x } = await setup();
    consent.update({ exclude: ['Notes/secret.md'] });
    x.setLinks([{ path: 'alias', target: 'Notes/Public' }, { path: 'out', target: null }]);
    for (const p of ['alias/../secret.md', 'ALIAS/./../secret.md', 'x/../alias/../secret.md', 'out/../Open.md', 'Notes/x/../secret.md']) expect(x.climbsIntoExcluded(p), p).toBe(true);
    for (const p of ['alias/../Open.md', 'secret.md', 'x/../secret.md']) expect(x.climbsIntoExcluded(p), p).toBe(false);
  });

  it('reports a lock made in this or another window', async () => {
    const window = new EventTarget();
    vi.stubGlobal('window', window);
    const { vault, x } = await setup();
    const seen: string[][] = [];
    const stop = createRoot((dispose) => {
      createComputed(() => void seen.push(x.policy()));
      return dispose;
    });
    rememberLockRoots(vault, ['Vault']);
    rememberLockRoots(vault, ['Vault']);
    expect(seen).toEqual([[], ['Vault']]);
    localStorage.setItem(lockRootsKey(vault), '["Other"]');
    window.dispatchEvent(Object.assign(new Event('storage'), { key: lockRootsKey(vault) }));
    expect(seen.at(-1)).toEqual(['Other']);
    stop();
    x.dispose();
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

  it('always covers the trash, also through a link', async () => {
    const { consent, x } = await setup();
    x.setLinks([{ path: 'AGENTS.md', target: '.trash/old.md' }, { path: 'bin', target: '.trash' }]);
    for (const p of ['.trash', '.Trash/a.md', 'AGENTS.md', 'bin/a.md']) expect(x.isExcluded(p), p).toBe(true);
    for (const p of ['Open.md', 'sub/.trash2/a.md']) expect(x.isExcluded(p), p).toBe(false);
    // The main process adds the trash itself, so only the links to it are listed.
    expect([x.active(), x.paths(), x.policy()]).toEqual([false, ['AGENTS.md', 'bin'], []]);
    consent.update({ exclude: ['Private'] });
    expect(x.paths()).toEqual(['Private', 'AGENTS.md', 'bin']);
    x.setLinks([]);
    expect(x.paths()).toEqual(['Private']);
  });

  it('follows every link whose name differs only in case', async () => {
    const { consent, x } = await setup();
    const twins = [{ path: 'Alias', target: 'Private' }, { path: 'alias', target: 'Public' }];
    for (const links of [twins, [...twins].reverse()]) {
      x.setLinks(links);
      consent.update({ exclude: ['Alias'] });
      for (const p of ['Private/a.md', 'Public/a.md', 'alias/a.md']) expect(x.isExcluded(p), p).toBe(true);
      expect(x.paths()).toEqual(expect.arrayContaining(['Alias', 'Private', 'Public', 'alias']));
      consent.update({ exclude: ['Private'] });
      expect(x.isExcluded('alias/a.md')).toBe(true);
      expect(x.isExcluded('Public/a.md')).toBe(false);
    }
    x.setLinks([{ path: 'Out', target: null }, { path: 'out', target: 'Public' }]);
    expect(x.isExcluded('out/a.md')).toBe(true);
  });

  it('lists excluded files under names that lead through several links', async () => {
    const { consent, x } = await setup();
    consent.update({ exclude: ['docs/secret'] });
    x.setLinks([{ path: 'L1', target: 'A' }, { path: 'A/L2', target: 'docs' }]);
    expect(x.paths()).toEqual(['docs/secret', 'A/L2/secret', 'L1/L2/secret']);
    expect(x.unprotected()).toEqual({ excluded: [], trash: [] });
    // A link to a folder above itself gives endless names.
    x.setLinks([{ path: 'all', target: '' }]);
    expect(x.isExcluded('all/all/docs/secret/a.md')).toBe(true);
    expect(x.isExcluded('all/Open.md')).toBe(false);
    expect(x.paths()).toEqual(expect.arrayContaining(['all/docs/secret', 'all/all/docs/secret']));
    expect(x.unprotected().excluded).toEqual(['all/all/all/all/all/all/docs/secret']);
    expect(x.unprotected().trash).toEqual(['all/all/all/all/all/all/.trash']);
  });

  it('spells its paths as the vault does now', async () => {
    const { vault, consent, x } = await setup();
    consent.update({ exclude: ['private/A.md', 'gone'] });
    expect(x.paths()).toEqual(['private/A.md', 'Private/a.md', 'gone']);
    await vault.createFolder('GONE');
    expect(x.paths()).toEqual(['private/A.md', 'Private/a.md', 'gone', 'GONE']);
    expect(x.policy()).toEqual(['gone', 'private/A.md']);
  });

  it('follows renames of excluded files and of the folders above them', async () => {
    const { vault, consent, x } = await setup();
    consent.update({ exclude: ['Private/a.md', 'Ideas', 'Private2'] });
    await vault.rename('Private/a.md', 'Private/b.md');
    await vault.rename('Private', 'Old/Deep');
    await vault.rename('Ideas', 'ideas');
    expect(consent.consent().exclude).toEqual(['Old/Deep/b.md', 'ideas', 'Private2']);
    expect(x.isExcluded('Old/Deep/b.md')).toBe(true);
    // Another file with nearly the same name does not take the exclusion along.
    await vault.create('One.md', '');
    await vault.create('one.md', '');
    consent.update({ exclude: ['One.md'] });
    await vault.rename('one.md', 'two.md');
    expect(consent.consent().exclude).toEqual(['One.md']);
    x.dispose();
    await vault.rename('One.md', 'three.md');
    expect(consent.consent().exclude).toEqual(['One.md']);
  });

  it('names the links to excluded files that it cannot protect', async () => {
    const { consent, x } = await setup();
    expect([x.active(), x.unprotected()]).toEqual([false, { excluded: [], trash: [] }]);
    consent.update({ exclude: ['Private'] });
    expect(x.active()).toBe(true);
    x.setLinks([
      { path: 'Salary (1)', target: 'Private/pay' },
      { path: 'Out (1)', target: null },
      { path: 'Private/in (1)', target: 'Private/pay' },
      { path: 'Fine (1)', target: 'Open.md' },
      { path: 'ok', target: 'Private' },
    ]);
    expect(x.unprotected()).toEqual({ excluded: ['Salary (1)'], trash: [] });
    expect(x.paths()).toEqual(['Private', 'ok']);
    x.setLinks([{ path: 'aaa', target: null }, ...Array.from({ length: 500 }, (_, i) => ({ path: `l${String(i).padStart(3, '0')}`, target: 'Private' }))]);
    expect(x.paths()).toHaveLength(500);
    expect(x.unprotected()).toEqual({ excluded: ['l499'], trash: [] });
  });

  it('tells links into the trash from links to locked notes', async () => {
    const { x } = await setup();
    x.setLinks([{ path: 'Old (1)', target: '.trash' }, { path: 'Lock (1)', target: 'Ideas/Plan.md.age' }]);
    expect(x.active()).toBe(false);
    expect(x.unprotected()).toEqual({ excluded: ['Lock (1)'], trash: ['Old (1)'] });
  });

  it('keeps the exclusions of another window when it follows a rename', async () => {
    const { vault } = await setup();
    const device = memoryDeviceStore();
    const [mine, other] = [createConsentStore(device, 'v'), createConsentStore(device, 'v')];
    mine.update({ exclude: ['Private'] });
    createExclusion({ vault } as unknown as App, mine);
    other.update({ exclude: ['Private', 'Ideas'] });
    await vault.rename('Private', 'Secret');
    expect(createConsentStore(device, 'v').consent().exclude).toEqual(['Secret', 'Ideas']);
  });

  it('lists the entries that no longer exist', async () => {
    const { vault } = await setup();
    const app = { vault } as unknown as App;
    expect(await missingEntries(app, ['Private', 'Gone', 'Private/a.md', 'Private/b.md'])).toEqual(['Gone', 'Private/b.md']);
    // The file system refuses to follow a link out of the vault.
    vi.spyOn(vault.fs, 'stat').mockRejectedValue(new Error('EACCES'));
    expect(await missingEntries(app, ['Out'])).toEqual([]);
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
