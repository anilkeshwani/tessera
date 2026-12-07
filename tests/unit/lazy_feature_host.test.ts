// @vitest-environment happy-dom
import { createRoot } from 'solid-js';
import { describe, expect, test, vi } from 'vitest';
import type { App, Feature } from '@/core/app';
import { CommandRegistry } from '@/core/commands';
import { lazyFeature } from '@/features/lazyFeature';

function fakeApp() {
  const views = new Map<string, any>();
  const panes = new Map<string, any>();
  const ribbon = new Map<string, any>();
  const tabs = new Map<string, any>();
  const notices: string[] = [];
  const workspace: any = {
    registerView: (d: any) => (views.set(d.type, d), () => views.delete(d.type)),
    registerPane: (d: any) => (panes.set(d.id, d), () => panes.delete(d.id)),
    registerRibbonAction: (d: any) => (ribbon.set(d.id, d), () => ribbon.delete(d.id)),
    registerSettingsTab: (d: any) => (tabs.set(d.id, d), () => tabs.delete(d.id)),
    registerStatusBarItem: () => () => {},
    registerFileMenu: () => () => {},
    activeFile: () => 'a.md',
  };
  const app = { commands: new CommandRegistry(), workspace, ui: { notice: (m: string) => notices.push(m) } } as unknown as App;
  return { app, views, panes, ribbon, tabs, notices };
}

function realFeature(log: string[]): Feature {
  return {
    id: 'demo',
    name: 'Demo',
    description: 'Demo feature',
    setup(app) {
      log.push('setup');
      const offs = [
        app.commands.register({ id: 'demo:run', name: 'Demo: run', run: () => void log.push('run') }),
        app.commands.register({ id: 'demo:cond', name: 'Demo: cond', check: (checking) => (checking ? false : void log.push('cond')) }),
        app.workspace.registerRibbonAction({ id: 'demo:ribbon', title: 'Demo', icon: 'file', onClick: () => void log.push('ribbon') }),
        app.commands.register({ id: 'demo:extra', name: 'Demo: extra', run: () => {} }),
      ];
      return () => {
        log.push('teardown');
        offs.forEach((o) => o());
      };
    },
  };
}

const manifest = {
  commands: [
    { id: 'demo:run', name: 'Demo: run' },
    { id: 'demo:cond', name: 'Demo: cond', available: () => true },
  ],
  ribbon: [{ id: 'demo:ribbon', title: 'Demo', icon: 'file' }],
};

const meta = { id: 'demo', name: 'Demo', description: 'Demo feature' };

describe('lazyFeature', () => {
  test('hands the real app to the feature, since modules key per-app state on its identity', async () => {
    const { app } = fakeApp();
    let seen: App | null = null;
    const real: Feature = { ...meta, setup: (a) => void (seen = a) };
    createRoot(() => lazyFeature(meta, async () => real, { commands: [{ id: 'x', name: 'X' }] }).setup(app));
    await app.commands.get('x')!.run!();
    expect(seen).toBe(app);
  });

  test('leaves the app registration methods as they were after setup', async () => {
    const { app } = fakeApp();
    const before = app.commands.register;
    createRoot(() => lazyFeature(meta, async () => realFeature([]), manifest).setup(app));
    await app.commands.get('demo:run')!.run!();
    expect(Object.prototype.hasOwnProperty.call(app.commands, 'register')).toBe(false);
    expect(app.commands.register).toBe(before);
  });

  test('registers stubs without loading the implementation', () => {
    const { app } = fakeApp();
    const load = vi.fn(async () => realFeature([]));
    createRoot(() => lazyFeature(meta, load, manifest).setup(app));
    expect(load).not.toHaveBeenCalled();
    expect(app.commands.get('demo:run')?.name).toBe('Demo: run');
    expect(app.commands.get('demo:cond')?.check?.(true)).toBe(true);
  });

  test('running a stub command loads the feature once and runs the real command', async () => {
    const { app } = fakeApp();
    const log: string[] = [];
    const load = vi.fn(async () => realFeature(log));
    createRoot(() => lazyFeature(meta, load, manifest).setup(app));
    await app.commands.get('demo:run')!.run!();
    await app.commands.get('demo:run')!.run!();
    expect(load).toHaveBeenCalledTimes(1);
    expect(log).toEqual(['setup', 'run', 'run']);
  });

  test('keeps the stubs in place after loading and does not register duplicates', async () => {
    const { app } = fakeApp();
    const stub = createRoot(() => lazyFeature(meta, async () => realFeature([]), manifest).setup(app));
    const before = app.commands.get('demo:run');
    await app.commands.get('demo:run')!.run!();
    expect(app.commands.get('demo:run')).toBe(before);
    // Registrations missing from the manifest pass through to the app.
    expect(app.commands.get('demo:extra')).toBeDefined();
    (stub as () => void)();
  });

  test('a conditional stub defers to the real check once loaded', async () => {
    const { app } = fakeApp();
    const log: string[] = [];
    createRoot(() => lazyFeature(meta, async () => realFeature(log), manifest).setup(app));
    const cmd = app.commands.get('demo:cond')!;
    expect(cmd.check!(true)).toBe(true);
    cmd.check!(false);
    await vi.waitFor(() => expect(log).toContain('cond'));
    expect(cmd.check!(true)).toBe(false);
  });

  test('a ribbon click loads the feature and forwards the click', async () => {
    const { app, ribbon } = fakeApp();
    const log: string[] = [];
    createRoot(() => lazyFeature(meta, async () => realFeature(log), manifest).setup(app));
    ribbon.get('demo:ribbon').onClick({} as MouseEvent);
    await vi.waitFor(() => expect(log).toEqual(['setup', 'ribbon']));
  });

  test('teardown removes the stubs and tears the real feature down', async () => {
    const { app } = fakeApp();
    const log: string[] = [];
    const off = createRoot(() => lazyFeature(meta, async () => realFeature(log), manifest).setup(app)) as () => void;
    await app.commands.get('demo:run')!.run!();
    off();
    expect(log).toContain('teardown');
    expect(app.commands.get('demo:run')).toBeUndefined();
    expect(app.commands.get('demo:extra')).toBeUndefined();
  });

  test('a failed load reports a notice and the next use retries', async () => {
    const { app, notices } = fakeApp();
    let fail = true;
    const log: string[] = [];
    const load = vi.fn(async () => {
      if (fail) throw new Error('offline');
      return realFeature(log);
    });
    createRoot(() => lazyFeature(meta, load, manifest).setup(app));
    await app.commands.get('demo:run')!.run!();
    expect(notices.filter((n) => n.includes('offline'))).toHaveLength(1);
    fail = false;
    await app.commands.get('demo:run')!.run!();
    expect(load).toHaveBeenCalledTimes(2);
    expect(log).toEqual(['setup', 'run']);
  });

  test('a pane stub reads its ribbon badge from the real pane once it loads', async () => {
    const { app, panes } = fakeApp();
    const real: Feature = {
      ...meta,
      setup: (a) => {
        const offs = [
          a.workspace.registerPane({ id: 'demo-pane', title: 'Demo', icon: 'file', side: 'left', badge: () => 7, component: () => null as never }),
          a.commands.register({ id: 'demo:run', name: 'Demo: run', run: () => {} }),
        ];
        return () => offs.forEach((o) => o());
      },
    };
    createRoot(() => lazyFeature(meta, async () => real, { commands: [{ id: 'demo:run', name: 'Demo: run' }], panes: [{ id: 'demo-pane', title: 'Demo', icon: 'file', side: 'left' }] }).setup(app));
    expect(panes.get('demo-pane').badge()).toBeNull();
    await app.commands.get('demo:run')!.run!();
    expect(panes.get('demo-pane').badge()).toBe(7);
  });

  test('a settings tab stub reads its count from the real tab once it loads', async () => {
    const { app, tabs } = fakeApp();
    const real: Feature = {
      ...meta,
      setup: (a) => {
        const offs = [
          a.workspace.registerSettingsTab({ id: 'demo-tab', title: 'Demo', count: () => ({ n: 3, unit: 'installed' }), component: () => null as never }),
          a.commands.register({ id: 'demo:run', name: 'Demo: run', run: () => {} }),
        ];
        return () => offs.forEach((o) => o());
      },
    };
    createRoot(() => lazyFeature(meta, async () => real, { commands: [{ id: 'demo:run', name: 'Demo: run' }], tabs: [{ id: 'demo-tab', title: 'Demo' }] }).setup(app));
    expect(tabs.get('demo-tab').count()).toBeUndefined();
    await app.commands.get('demo:run')!.run!();
    expect(tabs.get('demo-tab').count()).toEqual({ n: 3, unit: 'installed' });
  });
});
