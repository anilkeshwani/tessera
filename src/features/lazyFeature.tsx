import { createComponent, createComputed, createResource, createRoot, createSignal, onCleanup, Show, type Accessor, type JSX } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import type { App, Feature } from '@/core/app';
import type { Command } from '@/core/commands';
import type { MenuItem, PaneDefinition, RibbonAction, SettingsTab, StatusBarItem, ViewDefinition } from '@/ui/api';

/**
 * A feature split in two: a small eager stub that registers ids, names, icons and hotkeys, and the
 * real feature, which `load` fetches on first use. The real `setup` runs once against a wrapped
 * app whose register calls are captured instead of forwarded, so the stubs stay in place and
 * delegate to the captured definitions. Registrations the manifest does not list pass through.
 *
 * `tests/unit/lazy_features_manifest.test.ts` checks every manifest against its real feature.
 */

export type CommandSpec = Omit<Command, 'run' | 'check' | 'name'> & {
  /** Palette name. Leave it out to take it from `COMMAND_NAMES` in `featureText.ts`, which loads after first paint. */
  name?: string;
  /** Runs without loading the implementation (for example revealing a pane). */
  run?: (app: App) => void | Promise<void>;
  /**
   * Marks a command whose real version has a `check`. Before the implementation loads this
   * answers "is the command available now?"; afterwards the real `check` decides.
   */
  available?: (app: App) => boolean;
  conditional?: boolean;
};
export type ViewSpec = Pick<ViewDefinition, 'type' | 'extensions' | 'icon' | 'keepsTab' | 'splitState'> & {
  /** Like `ViewDefinition.title`, with the app for titles that depend on it. */
  title?: (state: Parameters<NonNullable<ViewDefinition['title']>>[0], app: App) => string;
  afterPaint?: boolean;
};
export type PaneSpec = Omit<PaneDefinition, 'component'>;
export type RibbonSpec = Omit<RibbonAction, 'onClick'> & { onClick?: RibbonAction['onClick'] };
export type TabSpec = Omit<SettingsTab, 'component' | 'title'> & {
  /** Leave it out to take it from `TAB_TITLES` in `featureText.ts`. */
  title?: string;
};
export type StatusSpec = Omit<StatusBarItem, 'component'>;

/** What an `eager` hook can do with the lazy half. */
export interface LazyHandle {
  /** True once the real feature has been set up. */
  ready: Accessor<boolean>;
  /** Loads and sets up the real feature. Resolves when done; rejects when loading fails. */
  ensure(): Promise<void>;
}

export interface LazyManifest {
  commands?: CommandSpec[];
  views?: ViewSpec[];
  panes?: PaneSpec[];
  ribbon?: RibbonSpec[];
  tabs?: TabSpec[];
  status?: StatusSpec[];
  /** The real feature contributes file menu items. */
  fileMenu?: boolean;
  /**
   * Load after startup (once the layout is restored and the browser is idle) instead of on first
   * use. For features with background work or UI that must exist without a trigger.
   */
  background?: boolean | ((app: App) => boolean);
  /** Behavior that must exist before the real feature loads, such as an event listener. */
  eager?: (app: App, lazy: LazyHandle) => void | (() => void);
}

interface Captured {
  commands: Map<string, Command>;
  views: Map<string, ViewDefinition>;
  panes: Map<string, PaneDefinition>;
  ribbon: Map<string, RibbonAction>;
  tabs: Map<string, SettingsTab>;
  status: Map<string, StatusBarItem>;
  fileMenus: ((paths: string[]) => MenuItem[])[];
}

const noop = () => {};

type FeatureText = typeof import('./featureText');
let featureText: FeatureText | null = null;
let featureTextLoad: Promise<FeatureText> | null = null;

/**
 * Loads the manifest text the first frame does not need: command names, settings tab titles and
 * feature descriptions. Code that shows that text (palette, shortcut editor, settings) awaits this.
 */
export function loadFeatureText(): Promise<FeatureText> {
  featureTextLoad ??= import('./featureText').then(
    (m) => (featureText = m),
    (err) => {
      featureTextLoad = null;
      throw err;
    },
  );
  return featureTextLoad;
}

/** Gives `obj[key]` from the deferred text when the manifest left it out; the id stands in until it loads. */
function deferredText<T extends object>(obj: T, key: 'name' | 'title', id: string, table: 'COMMAND_NAMES' | 'TAB_TITLES'): T {
  if ((obj as Record<string, unknown>)[key] !== undefined) return obj;
  return Object.defineProperty(obj, key, { get: () => featureText?.[table][id] ?? id, enumerable: true, configurable: true });
}

/** Runs `fn` with `obj[key]` replaced, then puts the original back, whether it was an own property or inherited. */
function withPatches<T>(patches: [object, string, (...args: any[]) => unknown][], fn: () => T): T {
  const saved = patches.map(([obj, key]) => [obj, key, Object.prototype.hasOwnProperty.call(obj, key), (obj as Record<string, unknown>)[key]] as const);
  for (const [obj, key, patch] of patches) (obj as Record<string, unknown>)[key] = patch;
  try {
    return fn();
  } finally {
    for (const [obj, key, own, value] of saved) {
      if (own) (obj as Record<string, unknown>)[key] = value;
      else delete (obj as Record<string, unknown>)[key];
    }
  }
}

class LazyHost implements LazyHandle {
  readonly captured: Captured = { commands: new Map(), views: new Map(), panes: new Map(), ribbon: new Map(), tabs: new Map(), status: new Map(), fileMenus: [] };
  /** Removals of the stub views and panes, for a real feature that takes one of its registrations back. */
  readonly stubOffs = { views: new Map<string, () => void>(), panes: new Map<string, () => void>() };
  readonly ready: Accessor<boolean>;
  private setReady: (v: boolean) => void;
  private promise: Promise<void> | null = null;
  private teardown: void | (() => void) = undefined;
  private disposeRoot: (() => void) | null = null;
  closed = false;

  constructor(
    private app: App,
    private feature: Pick<Feature, 'id' | 'name'>,
    private load: () => Promise<Feature>,
    private stubbed: { commands: Set<string>; views: Set<string>; panes: Set<string>; ribbon: Set<string>; tabs: Set<string>; status: Set<string>; fileMenu: boolean },
  ) {
    [this.ready, this.setReady] = createSignal(false);
  }

  get started(): boolean {
    return this.promise !== null;
  }

  ensure(): Promise<void> {
    if (!this.promise) {
      const p = this.run();
      this.promise = p;
      // A failed fetch (offline, stale deploy) can succeed later, so the next use retries it.
      p.catch((err) => {
        if ((err as { loadFailed?: boolean }).loadFailed && this.promise === p) this.promise = null;
      });
    }
    return this.promise;
  }

  private async run(): Promise<void> {
    let feature: Feature;
    try {
      feature = await this.load();
    } catch (err) {
      console.error(`feature "${this.feature.id}" failed to load`, err);
      this.app.ui.notice(`${this.feature.name} could not be loaded: ${(err as Error).message}`, { kind: 'error' });
      throw Object.assign(err instanceof Error ? err : new Error(String(err)), { loadFailed: true, reported: true });
    }
    if (this.closed) return;
    try {
      createRoot((dispose) => {
        this.disposeRoot = dispose;
        this.teardown = this.capture(() => feature.setup(this.app));
      });
    } catch (err) {
      console.error(`feature "${this.feature.id}" failed to start`, err);
      this.app.ui.notice(`${this.feature.name} failed to start: ${(err as Error).message}`, { kind: 'error' });
      this.dispose();
      throw Object.assign(err instanceof Error ? err : new Error(String(err)), { reported: true });
    }
    this.setReady(true);
  }

  dispose(): void {
    this.closed = true;
    try {
      if (typeof this.teardown === 'function') this.teardown();
    } catch (err) {
      console.error(`feature "${this.feature.id}" teardown failed`, err);
    } finally {
      this.teardown = undefined;
      this.disposeRoot?.();
      this.disposeRoot = null;
    }
  }

  /**
   * Runs the real `setup` with the register calls for stubbed ids redirected into `captured`.
   * The real `app` goes to the feature, since modules key per-app state on its identity.
   * Calls for anything else go through to the app.
   */
  private capture<T>(fn: () => T): T {
    const { app, captured, stubbed } = this;
    const ws = app.workspace;
    const cmds = app.commands;
    // Read before patching: the pass-through calls must reach the originals.
    const orig = { view: ws.registerView, pane: ws.registerPane, ribbon: ws.registerRibbonAction, tab: ws.registerSettingsTab, status: ws.registerStatusBarItem, fileMenu: ws.registerFileMenu, command: cmds.register };
    const keep = <V,>(set: Set<string>, map: Map<string, V>, key: string, value: V, pass: () => () => void, offs?: Map<string, () => void>) => {
      if (!set.has(key)) return pass();
      map.set(key, value);
      return () => offs?.get(key)?.();
    };
    return withPatches(
      [
        [ws, 'registerView', (d: ViewDefinition) => keep(stubbed.views, captured.views, d.type, d, () => orig.view.call(ws, d), this.stubOffs.views)],
        [ws, 'registerPane', (d: PaneDefinition) => keep(stubbed.panes, captured.panes, d.id, d, () => orig.pane.call(ws, d), this.stubOffs.panes)],
        [ws, 'registerRibbonAction', (d: RibbonAction) => keep(stubbed.ribbon, captured.ribbon, d.id, d, () => orig.ribbon.call(ws, d))],
        [ws, 'registerSettingsTab', (d: SettingsTab) => keep(stubbed.tabs, captured.tabs, d.id, d, () => orig.tab.call(ws, d))],
        [ws, 'registerStatusBarItem', (d: StatusBarItem) => keep(stubbed.status, captured.status, d.id, d, () => orig.status.call(ws, d))],
        [
          ws,
          'registerFileMenu',
          (fn: (paths: string[]) => MenuItem[]) => {
            if (!stubbed.fileMenu) return orig.fileMenu.call(ws, fn);
            captured.fileMenus.push(fn);
            return noop;
          },
        ],
        [cmds, 'register', (c: Command) => keep(stubbed.commands, captured.commands, c.id, c, () => orig.command.call(cmds, c))],
      ],
      fn,
    );
  }
}

const Placeholder = () => <div class="lazy-placeholder" aria-busy="true" style={{ width: '100%', height: '100%' }} />;

/**
 * Waits for the real feature, then renders what it registered under this key. With `enabled`,
 * loading starts the first time it returns true (a pane in a collapsed sidebar stays unloaded).
 */
function Loaded<T>(props: { host: LazyHost; what: string; get: () => T | undefined; enabled?: () => boolean; fallback?: JSX.Element; children: (v: T) => JSX.Element }): JSX.Element {
  const [wanted, setWanted] = createSignal(!props.enabled);
  createComputed(() => {
    if (props.enabled?.()) setWanted(true);
  });
  const [res] = createResource(wanted, async () => {
    await props.host.ensure();
    const v = props.get();
    if (!v) throw new Error(`${props.what} is missing from the loaded feature`);
    return v;
  });
  return (
    <Show when={!res.error} fallback={<div class="ws-view-error"><p>Could not load {props.what}: {String((res.error as Error)?.message ?? res.error)}</p></div>}>
      <Show when={res()} keyed fallback={props.fallback ?? <Placeholder />}>
        {(v) => props.children(v as T)}
      </Show>
    </Show>
  );
}

function runReal(host: LazyHost, app: App, id: string): Promise<void> {
  return host.ensure().then(async () => {
    const real = host.captured.commands.get(id);
    if (!real) throw new Error(`command "${id}" is missing from the loaded feature`);
    if (real.check) real.check(false);
    else await real.run?.();
  });
}

const reportFailure = (app: App, id: string) => (err: unknown) => {
  if ((err as { reported?: boolean })?.reported) return;
  console.error(`command ${id} failed`, err);
  app.ui.notice(`Could not run the command: ${(err as Error).message}`, { kind: 'error' });
};

function idle(fn: () => void): () => void {
  if (typeof requestIdleCallback === 'function') {
    const h = requestIdleCallback(fn, { timeout: 2000 });
    return () => cancelIdleCallback(h);
  }
  const h = setTimeout(fn, 200);
  return () => clearTimeout(h);
}

/** Calls `fn` after the layout is restored (the next `tessera:restored` mark), or after 10 s at most. */
function afterStartup(fn: () => void): () => void {
  const seen = performance.getEntriesByName('tessera:restored').length;
  let tries = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancelIdle = noop;
  const poll = () => {
    if (performance.getEntriesByName('tessera:restored').length > seen || ++tries > 200) cancelIdle = idle(fn);
    else timer = setTimeout(poll, 50);
  };
  poll();
  return () => {
    clearTimeout(timer);
    cancelIdle();
  };
}

export function lazyFeature(meta: Pick<Feature, 'id' | 'name' | 'core' | 'defaultOn'>, load: () => Promise<Feature>, manifest: LazyManifest): Feature {
  const m = manifest;
  const stubbed = {
    commands: new Set((m.commands ?? []).map((c) => c.id)),
    views: new Set((m.views ?? []).map((v) => v.type)),
    panes: new Set((m.panes ?? []).map((p) => p.id)),
    ribbon: new Set((m.ribbon ?? []).map((r) => r.id)),
    tabs: new Set((m.tabs ?? []).map((t) => t.id)),
    status: new Set((m.status ?? []).map((s) => s.id)),
    fileMenu: !!m.fileMenu,
  };
  return {
    ...meta,
    setup(app) {
      const host = new LazyHost(app, meta, load, stubbed);
      const offs: (() => void)[] = [];
      const ws = app.workspace;

      const command = (c: Omit<Command, 'name'> & { name?: string }) => deferredText(c as Command, 'name', c.id, 'COMMAND_NAMES');
      for (const c of m.commands ?? []) {
        const { run, available, conditional, ...info } = c;
        if (run) offs.push(app.commands.register(command({ ...info, run: () => run(app) })));
        else if (available || conditional) {
          offs.push(
            app.commands.register(command({
              ...info,
              check(checking) {
                const real = host.captured.commands.get(c.id);
                if (real) {
                  if (real.check) return real.check(checking);
                  if (!checking) void Promise.resolve(real.run?.()).catch(reportFailure(app, c.id));
                  return true;
                }
                if (available && !available(app)) return false;
                if (!checking) void runReal(host, app, c.id).catch(() => {});
                return true;
              },
            })),
          );
        } else offs.push(app.commands.register(command({ ...info, run: () => runReal(host, app, c.id).catch(reportFailure(app, c.id)) })));
      }
      for (const v of m.views ?? []) {
        const off = ws.registerView({
          ...v,
          title: v.title && ((st) => v.title!(st, app)),
          component: (props) => {
            const load = (enabled?: Accessor<boolean>) => createComponent(Loaded<ViewDefinition>, { host, what: `the ${v.type} view`, enabled, get: () => host.captured.views.get(v.type), children: (d) => <Dynamic component={d.component} leaf={props.leaf} /> });
            if (!v.afterPaint || host.started) return load();
            const [ready, setReady] = createSignal(false);
            let task: ReturnType<typeof setTimeout> | undefined;
            const frame = requestAnimationFrame(() => { task = setTimeout(() => setReady(true), 0); });
            onCleanup(() => { cancelAnimationFrame(frame); clearTimeout(task); });
            return load(ready);
          },
          menu: (leaf) => (host.ready() ? host.captured.views.get(v.type)?.menu?.(leaf) ?? [] : []),
          canClose: (leaf) => (host.ready() && host.captured.views.get(v.type)?.canClose?.(leaf)) || true,
          status: (leaf) => (host.ready() ? host.captured.views.get(v.type)?.status?.(leaf) : undefined),
          actions: (leaf) => (host.ready() ? host.captured.views.get(v.type)?.actions?.(leaf) ?? [] : []),
        });
        host.stubOffs.views.set(v.type, off);
        offs.push(off);
      }
      for (const p of m.panes ?? []) {
        const off = ws.registerPane({ ...p, badge: () => (host.ready() ? host.captured.panes.get(p.id)?.badge?.() ?? null : null), status: () => (host.ready() ? host.captured.panes.get(p.id)?.status?.() : undefined), component: () => createComponent(Loaded<PaneDefinition>, { host, what: `the ${p.title} pane`, get: () => host.captured.panes.get(p.id), enabled: () => ws.sidebarOpen(p.side), children: (d) => <Dynamic component={d.component} /> }) });
        host.stubOffs.panes.set(p.id, off);
        offs.push(off);
      }
      for (const r of m.ribbon ?? []) {
        const { onClick, ...info } = r;
        offs.push(ws.registerRibbonAction({ ...info, onClick: onClick ?? ((ev) => void host.ensure().then(() => host.captured.ribbon.get(r.id)?.onClick(ev)).catch(reportFailure(app, r.id))) }));
      }
      for (const t of m.tabs ?? []) {
        offs.push(
          ws.registerSettingsTab(deferredText({
            ...t,
            count: () => (host.ready() ? host.captured.tabs.get(t.id)?.count?.() : t.count?.()),
            component: () => createComponent(Loaded<SettingsTab>, { host, what: `the ${t.title ?? featureText?.TAB_TITLES[t.id] ?? t.id} settings`, get: () => host.captured.tabs.get(t.id), fallback: <div class="settings-loading" />, children: (d) => <Dynamic component={d.component} /> }),
          } as SettingsTab, 'title', t.id, 'TAB_TITLES')),
        );
      }
      for (const s of m.status ?? []) {
        offs.push(ws.registerStatusBarItem({ ...s, component: () => <Show when={host.ready() && host.captured.status.get(s.id)} keyed>{(d) => <Dynamic component={d.component} />}</Show> }));
      }
      if (m.fileMenu) {
        offs.push(
          ws.registerFileMenu((paths) => {
            if (!host.started) void host.ensure().catch(noop);
            const out: MenuItem[] = [];
            for (const fn of host.captured.fileMenus) {
              try {
                out.push(...fn(paths));
              } catch (err) {
                console.error('file menu contributor failed', err);
              }
            }
            return out;
          }),
        );
      }

      const eagerOff = m.eager?.(app, host);
      const background = typeof m.background === 'function' ? m.background(app) : !!m.background;
      const cancelBackground = background ? afterStartup(() => void host.ensure().catch(noop)) : noop;

      return () => {
        cancelBackground();
        eagerOff?.();
        host.dispose();
        for (const off of offs.reverse()) off();
      };
    },
  };
}
