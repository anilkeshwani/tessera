// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import type { App } from '@/core/app';
import { CommandRegistry } from '@/core/commands';
import { MemoryFS } from '@/core/fs/memory';
import { SettingsStore } from '@/core/settings';
import { Vault } from '@/core/vault';
import type { EditorRegistry } from '@/features/customize/plugins/api';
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
    registerRibbonAction: (d: { id: string }) => record('ribbon', d.id),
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

async function boot(files: Record<string, string>, opts: { enabled?: boolean; wanted?: string[] } = {}) {
  const h = await fakeApp(files);
  if (opts.enabled !== undefined || opts.wanted) h.settings.setData('plugins', { enabled: opts.enabled ?? false, plugins: opts.wanted ?? [] });
  const manager = createPluginManager(h.app, { evaluate, registry: async () => h.registry, appVersion: '0.1.0', loadTimeoutMs: 200 });
  return { ...h, manager };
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
        api.workspace.addRibbonAction({ id: 'rib', title: 'R', icon: 'x', onClick() {} });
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
    await t.manager.enable('full');
    expect(rec(t, 'full').status).toBe('enabled');

    expect(t.commands.get('full:hello')?.name).toBe('Plugin full: Hello');
    expect(t.reg.view[0].id).toBe('plugin:full:v');
    expect(t.reg.pane[0].id).toBe('plugin:full:pane');
    expect(t.reg.ribbon[0].id).toBe('plugin:full:rib');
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
    await t.manager.enable('cls');
    await t.manager.enable('fac');
    expect(t.commands.get('cls:c')).toBeDefined();
    expect(t.commands.get('fac:f')).toBeDefined();
    expect(rec(t, 'fac').status).toBe('enabled');
  });

  it('unloads fully when onunload throws', async () => {
    const main = 'module.exports = { onload(api) { api.addCommand({ id: "c", name: "C" }); }, onunload() { throw new Error("boom"); } };';
    const t = await boot(plugin('p', main), { enabled: true, wanted: [] });
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await t.manager.init();
    await t.manager.enable('p');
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
    await t.manager.enable('p');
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
    await t.manager.enable('d');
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
    await t.manager.enable('d');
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
    await t.manager.enable('d');
    expect(t.settings.data('plugins', { plugins: [] as string[] }).plugins).toEqual(['d']);
    await t.manager.disable('d');
    expect(t.settings.data('plugins', { plugins: ['x'] }).plugins).toEqual([]);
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
    await t.manager.enable(id);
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
    await t.manager.enable(id);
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
