// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import type { App } from '@/core/app';
import { CommandRegistry } from '@/core/commands';
import { MemoryFS } from '@/core/fs/memory';
import { SettingsStore } from '@/core/settings';
import { Vault } from '@/core/vault';
import type { EditorRegistry } from '@/features/customize/plugins/api';
import { createTrustStore, memoryDeviceStore, sha256Hex, type DeviceStore } from '@/features/customize/plugins/deviceStore';
import { compareVersions, createPluginManager, isEsmSource, parseManifest, toEsm } from '@/features/customize/plugins/loader';
import { SAMPLE_PLUGINS, sampleFiles } from '@/features/customize/plugins/samples';

type Reg = { id: string; off: ReturnType<typeof vi.fn> };

/** Minimal App: real fs, vault, commands and settings; the workspace and metadata record what plugins register. */
async function fakeApp(files: Record<string, string> = {}) {
  const fs = new MemoryFS('t', files);
  const vault = new Vault(fs);
  await vault.load();
  const settings = new SettingsStore(fs);
  const commands = new CommandRegistry();
  const reg: Record<string, Reg[]> = {};
  const record = (kind: string, id: string) => {
    const off = vi.fn();
    (reg[kind] ??= []).push({ id, off });
    return off;
  };
  const statusItems: { id: string; component: () => unknown }[] = [];
  const notices: string[] = [];
  const metaHandlers = new Map<string, Set<(...a: unknown[]) => void>>();
  const caches = new Map<string, { wordCount: number }>();
  const workspace = {
    registerView: (d: { type: string }) => record('view', d.type),
    registerPane: (d: { id: string }) => record('pane', d.id),
    registerRibbonAction: vi.fn((d: { id: string; order?: number }) => record('ribbon', d.id)),
    registerStatusBarItem: (d: { id: string; component: () => unknown }) => {
      statusItems.push(d);
      return record('status', d.id);
    },
    registerSettingsTab: (d: { id: string }) => record('settings-tab', d.id),
    activeFile: () => 'Note.md' as string | null,
    activeEditor: () => null,
    isMobile: () => false,
    revealPane: vi.fn(),
  };
  const metadata = {
    ready: Promise.resolve(),
    on: (name: string, fn: (...a: unknown[]) => void) => {
      const set = metaHandlers.get(name) ?? new Set();
      metaHandlers.set(name, set);
      set.add(fn);
      return () => set.delete(fn);
    },
    getCache: (p: string) => caches.get(p),
  };
  const app = { fs, vault, settings, commands, workspace, metadata, ui: { notice: (m: string) => notices.push(m) } } as unknown as App;
  const codeBlocks = new Map<string, (...a: any[]) => unknown>();
  const postProcessors = new Set<unknown>();
  const registry: EditorRegistry = {
    registerCodeBlockProcessor: (lang, fn) => {
      codeBlocks.set(lang, fn);
      return () => void codeBlocks.delete(lang);
    },
    registerPostProcessor: (fn) => {
      postProcessors.add(fn);
      return () => void postProcessors.delete(fn);
    },
  };
  return { app, fs, vault, settings, commands, reg, statusItems, notices, metaHandlers, caches, codeBlocks, postProcessors, registry };
}

/** Runs CommonJS-style source with `document` available, like the Blob import would. */
const evaluate = async (code: string) => {
  const module = { exports: {} as unknown };
  new Function('module', 'exports', 'document', code)(module, module.exports, document);
  return { default: module.exports };
};

const manifest = (id: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ id, name: `Plugin ${id}`, version: '1.0.0', minAppVersion: '0.1.0', description: 'd', author: 'a', ...extra });
const plugin = (id: string, main: string, extra: Record<string, unknown> = {}) => ({
  [`.tessera/plugins/${id}/manifest.json`]: manifest(id, extra),
  [`.tessera/plugins/${id}/main.js`]: main,
});

/** Writes what the user would have approved on this device: switch state, enabled ids and file hashes. */
async function seedTrust(device: DeviceStore, identity: string, fs: MemoryFS, enabled: boolean, wanted: string[]) {
  const approved: Record<string, { main: string; manifest: string }> = {};
  for (const id of wanted) {
    const main = await fs.readText(`.tessera/plugins/${id}/main.js`).catch(() => null);
    const man = await fs.readText(`.tessera/plugins/${id}/manifest.json`).catch(() => null);
    if (main !== null && man !== null) approved[id] = { main: await sha256Hex(main), manifest: await sha256Hex(man) };
  }
  createTrustStore(device, identity).write({ enabled, on: wanted, approved });
}

async function boot(files: Record<string, string>, opts: { enabled?: boolean; wanted?: string[]; device?: DeviceStore; identity?: string } = {}) {
  const h = await fakeApp(files);
  const device = opts.device ?? memoryDeviceStore();
  const identity = opts.identity ?? 'memory|t|';
  if (opts.enabled !== undefined || opts.wanted) await seedTrust(device, identity, h.fs, opts.enabled ?? false, opts.wanted ?? []);
  const manager = createPluginManager(h.app, { evaluate, registry: async () => h.registry, appVersion: '0.1.0', loadTimeoutMs: 200, deviceStore: device, identity });
  return { ...h, manager, device, identity };
}
const rec = (m: { manager: ReturnType<typeof createPluginManager> }, id: string) => m.manager.records().find((r) => r.id === id)!;

describe('plugin source helpers', () => {
  it('detects ES modules and wraps CommonJS-style source', () => {
    expect(isEsmSource('export default {}')).toBe(true);
    expect(isEsmSource('import x from "y"; export default x')).toBe(true);
    expect(isEsmSource('module.exports = { onload() { import("x"); } }')).toBe(false);
    expect(toEsm('export default 1')).toBe('export default 1');
    expect(toEsm('module.exports = 1')).toContain('export default module.exports');
  });

  it('compares versions numerically', () => {
    expect(compareVersions('0.10.0', '0.9.0')).toBeGreaterThan(0);
    expect(compareVersions('1.0', '1.0.0')).toBe(0);
    expect(compareVersions('0.1.0', '0.2.0')).toBeLessThan(0);
  });

  it('validates manifests', () => {
    expect('manifest' in parseManifest({ id: 'a-b', name: 'A', version: '1' }, 'a-b')).toBe(true);
    expect(parseManifest({ id: 'Bad Id', name: 'A', version: '1' })).toHaveProperty('error');
    expect(parseManifest({ id: 'a', name: 'A', version: '1' }, 'other')).toHaveProperty('error');
    expect(parseManifest({ id: 'a', version: '1' })).toHaveProperty('error');
    expect(parseManifest(null)).toHaveProperty('error');
  });
});

describe('plugin safe mode', () => {
  it('runs no plugin code until plugins are enabled', async () => {
    const main = 'globalThis.__ran = (globalThis.__ran || 0) + 1; module.exports = { onload() {} }';
    const t = await boot(plugin('p1', main), { enabled: false, wanted: ['p1'] });
    delete (globalThis as { __ran?: number }).__ran;
    await t.manager.init();
    expect(rec(t, 'p1').status).toBe('disabled');
    expect((globalThis as { __ran?: number }).__ran).toBeUndefined();
    await t.manager.setPluginsEnabled(true);
    expect(rec(t, 'p1').status).toBe('enabled');
    expect((globalThis as { __ran?: number }).__ran).toBe(1);
    await t.manager.setPluginsEnabled(false);
    expect(rec(t, 'p1').status).toBe('disabled');
  });

  it('keeps a plugin off when it was not turned on individually', async () => {
    const t = await boot(plugin('p1', 'module.exports = { onload() { throw new Error("must not load"); } }'), { enabled: true, wanted: [] });
    await t.manager.init();
    expect(rec(t, 'p1').status).toBe('disabled');
  });
});

describe('plugin lifecycle', () => {
  const FULL = `
    module.exports = {
      onload(api) {
        globalThis.__log = [];
        const log = (m) => globalThis.__log.push(m);
        api.addCommand({ id: 'hello', name: 'Hello', run: () => log('ran') });
        api.workspace.registerView({ type: 'v', title: 'V', icon: 'x', mount() {} });
        api.workspace.registerPane({ id: 'pane', title: 'P', icon: 'x', side: 'right', mount() {} });
        api.workspace.addRibbonAction({ id: 'rib', title: 'R', icon: 'x', order: 12, onClick() {} });
        api.workspace.addStatusBarItem().setText('hi');
        api.registerCodeBlockProcessor('thing', () => {});
        api.registerPostProcessor(() => {});
        api.addSettingTab([{ key: 'k', type: 'toggle', name: 'K', default: true }]);
        api.on('vault:create', (p) => log('create ' + p));
        api.registerInterval(() => log('tick'), 10);
        api.registerDomEvent(document, 'x-test', () => log('dom'));
        api.addCleanup(() => log('cleanup-1'));
        api.addCleanup(() => log('cleanup-2'));
        globalThis.__api = api;
      },
      onunload() { globalThis.__log.push('onunload'); },
    };`;

  it('registers everything through the facade and removes it all on disable', async () => {
    const t = await boot(plugin('full', FULL), { enabled: true, wanted: [] });
    await t.manager.init();
    await t.manager.enable('full', (await t.manager.needsApproval('full'))?.hashes);
    expect(rec(t, 'full').status).toBe('enabled');

    expect(t.commands.get('full:hello')?.name).toBe('Plugin full: Hello');
    expect(t.reg.view[0].id).toBe('plugin:full:v');
    expect(t.reg.pane[0].id).toBe('plugin:full:pane');
    expect(t.reg.ribbon[0].id).toBe('plugin:full:rib');
    expect(t.app.workspace.registerRibbonAction).toHaveBeenCalledWith(expect.objectContaining({ order: 12 }));
    expect(t.reg.status).toHaveLength(1);
    expect(t.reg['settings-tab'][0].id).toBe('plugin-full');
    expect(t.codeBlocks.has('thing')).toBe(true);
    expect(t.postProcessors.size).toBe(1);

    await t.vault.create('A.md', 'x');
    const g = globalThis as unknown as { __log: string[]; __api: any };
    expect(g.__log).toContain('create A.md');
    document.dispatchEvent(new Event('x-test'));
    expect(g.__log).toContain('dom');
    await new Promise((r) => setTimeout(r, 35));
    expect(g.__log).toContain('tick');

    await t.manager.disable('full');
    expect(rec(t, 'full').status).toBe('disabled');
    expect(t.commands.get('full:hello')).toBeUndefined();
    for (const kind of Object.keys(t.reg)) for (const r of t.reg[kind]) expect(r.off, `${kind} ${r.id}`).toHaveBeenCalledTimes(1);
    expect(t.codeBlocks.size).toBe(0);
    expect(t.postProcessors.size).toBe(0);

    // onunload first, then cleanups in reverse order.
    expect(g.__log.slice(g.__log.indexOf('onunload'))).toEqual(['onunload', 'cleanup-2', 'cleanup-1']);
    g.__log.length = 0;
    await t.vault.create('B.md', 'x');
    document.dispatchEvent(new Event('x-test'));
    await new Promise((r) => setTimeout(r, 35));
    expect(g.__log).toEqual([]);

    // A late call from a plugin that kept a reference is ignored instead of leaking a registration.
    const before = t.commands.list().length;
    g.__api.addCommand({ id: 'late', name: 'Late', run() {} });
    expect(t.commands.list().length).toBe(before);
  });

  it('supports a class and a factory function as the default export', async () => {
    const cls = 'class P { onload(api) { api.addCommand({ id: "c", name: "C" }); } } module.exports = P;';
    const factory = 'module.exports = (api) => ({ onload() { api.addCommand({ id: "f", name: "F" }); } });';
    const t = await boot({ ...plugin('cls', cls), ...plugin('fac', factory) }, { enabled: true, wanted: [] });
    await t.manager.init();
    await t.manager.enable('cls', (await t.manager.needsApproval('cls'))?.hashes);
    await t.manager.enable('fac', (await t.manager.needsApproval('fac'))?.hashes);
    expect(t.commands.get('cls:c')).toBeDefined();
    expect(t.commands.get('fac:f')).toBeDefined();
    expect(rec(t, 'fac').status).toBe('enabled');
  });

  it('unloads fully when onunload throws', async () => {
    const main = 'module.exports = { onload(api) { api.addCommand({ id: "c", name: "C" }); }, onunload() { throw new Error("boom"); } };';
    const t = await boot(plugin('p', main), { enabled: true, wanted: [] });
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await t.manager.init();
    await t.manager.enable('p', (await t.manager.needsApproval('p'))?.hashes);
    await t.manager.disable('p');
    expect(t.commands.get('p:c')).toBeUndefined();
    expect(rec(t, 'p').status).toBe('disabled');
    err.mockRestore();
  });

  it('reload runs onunload and onload again', async () => {
    const main = 'globalThis.__loads = (globalThis.__loads || 0) + 1; module.exports = { onload(api) { api.addCommand({ id: "c", name: "C" }); } };';
    const t = await boot(plugin('p', main), { enabled: true, wanted: [] });
    (globalThis as { __loads?: number }).__loads = 0;
    await t.manager.init();
    await t.manager.enable('p', (await t.manager.needsApproval('p'))?.hashes);
    await t.manager.reload('p');
    expect((globalThis as { __loads?: number }).__loads).toBe(2);
    expect(t.commands.list().filter((c) => c.id === 'p:c')).toHaveLength(1);
  });
});

describe('plugin error isolation', () => {
  it('shows each failure on its plugin, cleans up partial registrations and keeps the others running', async () => {
    const t = await boot(
      {
        ...plugin('throws', 'module.exports = { onload(api) { api.addCommand({ id: "x", name: "X" }); throw new Error("kaput"); } };'),
        ...plugin('syntax', 'module.exports = {{{'),
        ...plugin('nomain', ''),
        ...plugin('shape', 'module.exports = { nothing: true };'),
        ...plugin('future', 'module.exports = { onload() {} };', { minAppVersion: '9.0.0' }),
        ...plugin('slow', 'module.exports = { onload() { return new Promise(() => {}); } };'),
        ...plugin('good', 'module.exports = { onload(api) { api.addCommand({ id: "ok", name: "OK" }); } };'),
        '.tessera/plugins/badmanifest/manifest.json': '{"id": 1}',
        '.tessera/plugins/badmanifest/main.js': 'module.exports = {}',
      },
      { enabled: true, wanted: ['throws', 'syntax', 'nomain', 'shape', 'future', 'slow', 'good', 'badmanifest'] },
    );
    await t.app.fs.remove('.tessera/plugins/nomain/main.js');
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(t.manager.init()).resolves.toBeUndefined();

    expect(rec(t, 'good').status).toBe('enabled');
    expect(t.commands.get('good:ok')).toBeDefined();
    expect(rec(t, 'throws')).toMatchObject({ status: 'error', error: 'kaput' });
    expect(t.commands.get('throws:x')).toBeUndefined();
    expect(rec(t, 'syntax').status).toBe('error');
    expect(rec(t, 'nomain').error).toBe('main.js is missing');
    expect(rec(t, 'shape').error).toMatch(/onload/);
    expect(rec(t, 'future').error).toMatch(/needs Tessera 9.0.0/);
    expect(rec(t, 'slow').error).toMatch(/took longer/);
    expect(rec(t, 'badmanifest')).toMatchObject({ status: 'error', manifest: null });
    err.mockRestore();
  });

  it('keeps a throwing event handler from breaking other handlers or the app', async () => {
    const main = 'module.exports = { onload(api) { api.on("vault:create", () => { throw new Error("handler"); }); api.on("vault:create", (p) => { globalThis.__seen = p; }); } };';
    const t = await boot(plugin('p', main), { enabled: true, wanted: ['p'] });
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await t.manager.init();
    await t.vault.create('N.md', '');
    expect((globalThis as { __seen?: string }).__seen).toBe('N.md');
    err.mockRestore();
  });
});

describe('plugin data and settings', () => {
  const MAIN = `module.exports = { async onload(api) {
    globalThis.__data = await api.loadData();
    await api.saveData({ count: ((globalThis.__data && globalThis.__data.count) || 0) + 1 });
    api.addSettingTab([{ key: 'goal', type: 'number', name: 'Goal', default: 7 }]);
    globalThis.__settings = api.settings;
  } };`;

  it('persists data.json per plugin across reloads', async () => {
    const t = await boot({ ...plugin('d', MAIN), ...plugin('other', 'module.exports = { onload() {} };') }, { enabled: true, wanted: [] });
    await t.manager.init();
    await t.manager.enable('d', (await t.manager.needsApproval('d'))?.hashes);
    expect((globalThis as { __data?: unknown }).__data).toBeNull();
    expect(JSON.parse(await t.fs.readText('.tessera/plugins/d/data.json'))).toEqual({ count: 1 });
    await t.manager.reload('d');
    expect((globalThis as { __data?: { count: number } }).__data).toEqual({ count: 1 });
    expect(JSON.parse(await t.fs.readText('.tessera/plugins/d/data.json'))).toEqual({ count: 2 });
    expect(await t.fs.stat('.tessera/plugins/other/data.json')).toBeNull();
  });

  it('returns schema defaults, stores changes in settings.json and restores them on reload', async () => {
    const t = await boot(plugin('d', MAIN), { enabled: true, wanted: [] });
    await t.manager.init();
    await t.manager.enable('d', (await t.manager.needsApproval('d'))?.hashes);
    const s = (globalThis as unknown as { __settings: { get(k: string): unknown; set(k: string, v: unknown): void } }).__settings;
    expect(s.get('goal')).toBe(7);
    s.set('goal', 900);
    expect(s.get('goal')).toBe(900);
    await vi.waitFor(async () => expect(JSON.parse(await t.fs.readText('.tessera/plugins/d/settings.json'))).toEqual({ goal: 900 }));
    await t.manager.reload('d');
    expect((globalThis as unknown as { __settings: { get(k: string): unknown } }).__settings.get('goal')).toBe(900);
  });

  it('keeps the enabled list in the vault settings', async () => {
    const t = await boot(plugin('d', MAIN), { enabled: true, wanted: [] });
    await t.manager.init();
    await t.manager.enable('d', (await t.manager.needsApproval('d'))?.hashes);
    const trust = createTrustStore(t.device, t.identity);
    expect(trust.read().on).toEqual(['d']);
    expect(Object.keys(trust.read().approved)).toEqual(['d']);
    await t.manager.disable('d');
    expect(trust.read().on).toEqual([]);
    // Nothing about plugins is written into the vault's settings.
    expect(t.settings.data('plugins', null)).toBeNull();
  });
});

describe('plugin installation', () => {
  it('writes manifest.json and main.js and lists the plugin', async () => {
    const t = await boot({}, { enabled: true, wanted: [] });
    const id = await t.manager.install([
      { name: 'manifest.json', text: manifest('mine') },
      { name: 'main.js', text: 'module.exports = { onload() {} };' },
    ]);
    expect(id).toBe('mine');
    expect(await t.fs.stat('.tessera/plugins/mine/main.js')).not.toBeNull();
    expect(rec(t, 'mine').manifest?.name).toBe('Plugin mine');
  });

  it('rejects incomplete or invalid selections', async () => {
    const t = await boot({});
    await expect(t.manager.install([{ name: 'main.js', text: '' }])).rejects.toThrow(/manifest.json and main.js/);
    await expect(t.manager.install([{ name: 'manifest.json', text: '{oops' }, { name: 'main.js', text: '' }])).rejects.toThrow(/not valid JSON/);
    await expect(t.manager.install([{ name: 'manifest.json', text: manifest('../evil') }, { name: 'main.js', text: '' }])).rejects.toThrow(/"id"/);
    expect(t.manager.records()).toEqual([]);
  });

  it('uninstalls a plugin and removes its folder', async () => {
    const t = await boot(plugin('gone', 'module.exports = { onload(api) { api.addCommand({ id: "c", name: "C" }); } };'), { enabled: true, wanted: ['gone'] });
    await t.manager.init();
    expect(t.commands.get('gone:c')).toBeDefined();
    await t.manager.uninstall('gone');
    expect(t.commands.get('gone:c')).toBeUndefined();
    expect(await t.fs.stat('.tessera/plugins/gone')).toBeNull();
    expect(t.manager.records()).toEqual([]);
  });
});

describe('sample plugins', () => {
  it('word goal shows progress in a status bar item and follows events', async () => {
    const t = await boot({}, { enabled: true, wanted: [] });
    t.caches.set('Note.md', { wordCount: 250 });
    const id = await t.manager.install(sampleFiles(SAMPLE_PLUGINS[0]));
    await t.manager.enable(id, (await t.manager.needsApproval(id))?.hashes);
    expect(rec(t, id).status).toBe('enabled');
    const el = t.statusItems[0].component() as HTMLElement;
    expect(el.textContent).toBe('250 / 500 words (50%)');
    t.caches.set('Note.md', { wordCount: 600 });
    for (const fn of t.metaHandlers.get('changed') ?? []) fn('Note.md');
    expect(el.textContent).toBe('600 / 500 words (100%)');
    await t.manager.disable(id);
    expect(t.reg.status[0].off).toHaveBeenCalled();
    expect(t.metaHandlers.get('changed')?.size ?? 0).toBe(0);
  });

  it('kanban-lite renders board blocks and removes its style on unload', async () => {
    const t = await boot({}, { enabled: true, wanted: [] });
    const id = await t.manager.install(sampleFiles(SAMPLE_PLUGINS[1]));
    await t.manager.enable(id, (await t.manager.needsApproval(id))?.hashes);
    const proc = t.codeBlocks.get('board')!;
    const el = document.createElement('div');
    await proc('Todo: a | b\nDone: c\nnot a column', el, { sourcePath: 'N.md', addCleanup() {}, getSectionInfo: () => null });
    expect(el.querySelectorAll('.kl-col')).toHaveLength(2);
    expect(el.querySelectorAll('.kl-card')).toHaveLength(3);
    expect(el.querySelector('.kl-title')?.textContent).toBe('Todo');
    expect(document.head.querySelectorAll('style').length).toBeGreaterThan(0);
    await t.manager.disable(id);
    expect(t.codeBlocks.has('board')).toBe(false);
    expect(document.head.querySelectorAll('style')).toHaveLength(0);
  });
});

describe('plugin trust model', () => {
  const MAIN = 'globalThis.__trusted = (globalThis.__trusted || 0) + 1; module.exports = { onload(api) { api.addCommand({ id: "c", name: "C" }); } };';

  it('loads nothing from a vault whose settings.json claims plugins are enabled, on a fresh device', async () => {
    const claim = JSON.stringify({ data: { plugins: { enabled: true, plugins: ['p'] } } });
    const t = await boot({ ...plugin('p', MAIN), '.tessera/settings.json': claim });
    await t.settings.load();
    (globalThis as { __trusted?: number }).__trusted = 0;
    await t.manager.init();
    expect(rec(t, 'p').status).toBe('disabled');
    expect((globalThis as { __trusted?: number }).__trusted).toBe(0);
    expect(t.manager.pluginsEnabled()).toBe(false);
    expect(t.manager.isWanted('p')).toBe(false);
  });

  it('stays off when the device has no storage', async () => {
    const none: DeviceStore = { available: false, get: () => null, set() {}, remove() {} };
    const t = await boot(plugin('p', MAIN), { device: none });
    await t.manager.init();
    expect(t.manager.canTrust).toBe(false);
    await expect(t.manager.setPluginsEnabled(true)).rejects.toThrow(/no storage/);
    await expect(t.manager.enable('p')).rejects.toThrow(/no storage/);
    expect(rec(t, 'p').status).toBe('disabled');
  });

  it('does not load changed main.js until it is approved again', async () => {
    const t = await boot(plugin('p', MAIN), { enabled: true, wanted: ['p'] });
    await t.manager.init();
    expect(rec(t, 'p').status).toBe('enabled');
    await t.manager.dispose();
    await t.fs.writeText('.tessera/plugins/p/main.js', MAIN + '\n// synced from elsewhere');
    (globalThis as { __trusted?: number }).__trusted = 0;
    const t2 = createPluginManager(t.app, { evaluate, registry: async () => t.registry, appVersion: '0.1.0', deviceStore: t.device, identity: t.identity });
    await t2.init();
    expect(t2.records().find((r) => r.id === 'p')?.status).toBe('review');
    expect((globalThis as { __trusted?: number }).__trusted).toBe(0);
    const info = await t2.needsApproval('p');
    expect(info).toMatchObject({ name: 'Plugin p', version: '1.0.0' });
    expect(info!.size).toBeGreaterThan(MAIN.length);
    // Files swapped while the approval dialog is open are refused: approval covers the reviewed code only.
    await t.fs.writeText('.tessera/plugins/p/main.js', MAIN + '\n// swapped during review');
    await expect(t2.enable('p', info!.hashes)).rejects.toThrow(/changed since it was reviewed/);
    await expect(t2.enable('p')).rejects.toThrow(/changed since it was reviewed/);
    expect((globalThis as { __trusted?: number }).__trusted).toBe(0);
    await t2.enable('p', (await t2.needsApproval('p'))?.hashes);
    expect(t2.records().find((r) => r.id === 'p')?.status).toBe('enabled');
    expect(await t2.needsApproval('p')).toBeNull();
  });

  it('treats a changed manifest as a change too', async () => {
    const t = await boot(plugin('p', MAIN), { enabled: true, wanted: ['p'] });
    await t.fs.writeText('.tessera/plugins/p/manifest.json', manifest('p', { description: 'now different' }));
    await t.manager.init();
    expect(rec(t, 'p').status).toBe('review');
  });

  it('approval is per vault identity', async () => {
    const device = memoryDeviceStore();
    const a = await boot(plugin('p', MAIN), { enabled: true, wanted: ['p'], device, identity: 'opfs|Vault A|' });
    await a.manager.init();
    expect(rec(a, 'p').status).toBe('enabled');
    // The same files and the same device, opened as a different vault.
    const b = await boot(plugin('p', MAIN), { device, identity: 'opfs|Vault B|' });
    await b.manager.init();
    expect(b.manager.pluginsEnabled()).toBe(false);
    expect(rec(b, 'p').status).toBe('disabled');
    expect(b.manager.isWanted('p')).toBe(false);
  });

  it('records approval when files are installed from the tab, but still needs the toggle', async () => {
    const t = await boot({}, { enabled: true, wanted: [] });
    const id = await t.manager.install(sampleFiles(SAMPLE_PLUGINS[1]));
    expect(await t.manager.needsApproval(id)).toBeNull();
    expect(rec(t, id).status).toBe('disabled');
    await t.manager.enable(id, (await t.manager.needsApproval(id))?.hashes);
    expect(rec(t, id).status).toBe('enabled');
  });
});
