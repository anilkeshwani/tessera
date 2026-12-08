// @vitest-environment happy-dom
import { createRoot } from 'solid-js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import type { App } from '@/core/app';
import { CanvasController } from '@/features/canvas/controller';
import { createBaseController } from '@/features/bases/controller';
import { installNative, newVaultId, remoteApp } from './remote_editor_fakes';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
  vi.useRealTimers();
});

const sha = (t: string) => createHash('sha256').update(t, 'utf8').digest('hex');
const EMPTY_CANVAS = '{"nodes":[],"edges":[]}';
const node = (id: string) => ({ id, type: 'text', text: id, x: 0, y: 0, width: 100, height: 60 });

async function canvasSetup(text = EMPTY_CANVAS) {
  const id = newVaultId();
  const native = installNative('connected');
  const env = await remoteApp(id, { 'c.canvas': text });
  const app = { ...env.app, settings: { data: () => ({}) } } as unknown as App;
  const c = createRoot((dispose) => {
    cleanups.push(dispose);
    return new CanvasController(app, 'c.canvas');
  });
  cleanups.push(() => c.dispose(), () => native.uninstall());
  await c.load();
  return { ...env, id, native, c };
}

describe('canvas on a remote vault', () => {
  it('stays dirty when offline and saves after the connection returns', async () => {
    const { c, fs, native, id, notices } = await canvasSetup();
    fs.offline = true;
    native.set(id, 'offline');
    c.commit({ nodes: [node('a')], edges: [] } as never);
    await c.flush();
    expect(await fs.serverText('c.canvas')).toBe(EMPTY_CANVAS);
    expect(c.isDirty()).toBe(true);
    expect(notices).toEqual([]);
    fs.offline = false;
    native.set(id, 'connected');
    await vi.waitFor(async () => expect(JSON.parse(await fs.serverText('c.canvas')).nodes.map((n: { id: string }) => n.id)).toEqual(['a']));
    await vi.waitFor(() => expect(c.isDirty()).toBe(false));
  });

  it('keeps a server change as a conflict copy instead of overwriting it', async () => {
    const { c, fs, vault, notices } = await canvasSetup();
    const remote = JSON.stringify({ nodes: [node('remote')], edges: [] });
    await fs.server('c.canvas', remote);
    c.commit({ nodes: [node('local')], edges: [] } as never);
    await c.flush();
    const copy = vault.files().find((f) => f.path.startsWith('c (conflict '));
    expect(copy).toBeDefined();
    expect(await fs.serverText(copy!.path)).toBe(remote);
    expect(JSON.parse(await fs.serverText('c.canvas')).nodes.map((n: { id: string }) => n.id)).toEqual(['local']);
    expect(notices.some((n) => n.message.includes('kept as'))).toBe(true);
  });

  it('expects the server text it just read, so a change after that read is not overwritten', async () => {
    const { c, fs, vault } = await canvasSetup();
    const remote = JSON.stringify({ nodes: [node('remote')], edges: [] });
    fs.beforeWrite = async (path) => {
      if (path !== 'c.canvas') return;
      fs.beforeWrite = undefined;
      await fs.server('c.canvas', remote);
      await fs.readTextMany(['c.canvas']);
    };
    c.commit({ nodes: [node('local')], edges: [] } as never);
    await c.flush();
    expect(fs.expects[0]).toEqual({ hash: sha(EMPTY_CANVAS) });
    const copy = vault.files().find((f) => f.path.startsWith('c (conflict '));
    expect(copy).toBeDefined();
    expect(await fs.serverText(copy!.path)).toBe(remote);
  });
});

describe('database on a remote vault', () => {
  it('keeps a view edit queued while offline and writes it after reconnecting', async () => {
    const id = newVaultId();
    const native = installNative('connected');
    const env = await remoteApp(id, { 'Test.base': 'views: [{ type: table, name: Table }]' });
    cleanups.push(() => native.uninstall());
    const app = {
      ...env.app,
      fs: env.fs,
      files: { createNote: async () => undefined, newNoteFolder: () => '' },
      metadata: { getCache: () => null, propertyNames: () => new Map(), allTags: () => [], resolve: () => null, on: () => () => {} },
    } as unknown as App;
    const controller = createRoot((dispose) => {
      cleanups.push(dispose);
      return createBaseController({ app, path: 'Test.base', thisPath: () => 'Test.base' });
    });
    await vi.waitFor(() => expect(controller.view()?.name).toBe('Table'));
    env.fs.offline = true;
    native.set(id, 'offline');
    controller.editView((view) => { view.name = 'Offline edit'; });
    await new Promise((r) => setTimeout(r, 600));
    expect(await env.fs.serverText('Test.base')).toContain('name: Table');
    expect(controller.view()?.name).toBe('Offline edit');
    expect(env.notices).toEqual([]);
    env.fs.offline = false;
    native.set(id, 'connected');
    await vi.waitFor(async () => expect(await env.fs.serverText('Test.base')).toContain('Offline edit'), { timeout: 2000 });
  });

  it('expects the text it read before writing and rebases over a change that lands after that read', async () => {
    const id = newVaultId();
    const native = installNative('connected');
    const initial = 'views: [{ type: table, name: Table }, { type: table, name: Other }]';
    const env = await remoteApp(id, { 'Test.base': initial });
    cleanups.push(() => native.uninstall());
    const app = {
      ...env.app,
      fs: env.fs,
      files: { createNote: async () => undefined, newNoteFolder: () => '' },
      metadata: { getCache: () => null, propertyNames: () => new Map(), allTags: () => [], resolve: () => null, on: () => () => {} },
    } as unknown as App;
    const controller = createRoot((dispose) => {
      cleanups.push(dispose);
      return createBaseController({ app, path: 'Test.base', thisPath: () => 'Test.base' });
    });
    await vi.waitFor(() => expect(controller.view()?.name).toBe('Table'));
    env.fs.beforeWrite = async () => {
      env.fs.beforeWrite = undefined;
      await env.fs.server('Test.base', initial.replace('name: Other', 'name: Renamed on server'));
      await env.fs.readTextMany(['Test.base']);
    };
    controller.editOptions(0, (t) => { t.wrap = ['file.name']; });
    await vi.waitFor(async () => {
      const text = await env.fs.serverText('Test.base');
      expect(text).toContain('file.name');
      expect(text).toContain('Renamed on server');
    }, { timeout: 3000 });
    expect(env.fs.expects[0]).toEqual({ hash: sha(initial) });
  });
});
