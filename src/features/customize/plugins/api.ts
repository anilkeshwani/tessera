import { createEffect, createRoot, createSignal, getOwner, onCleanup, runWithOwner, untrack, type Accessor, type JSX } from 'solid-js';
import type { App } from '@/core/app';
import {
  PLUGIN_API_VERSION,
  type PluginApi, type PluginCodeBlockProcessor, type PluginEvents, type PluginManifest, type PluginPostProcessor,
  type PluginRenderContext, type PluginSettingField, type PluginSettingValue,
} from '@/core/pluginApi';
import { PLUGINS_DIR } from '../shared';

/** The editor's registration functions. Injected so the loader never imports the editor. */
export interface EditorRegistry {
  registerCodeBlockProcessor(lang: string, fn: (source: string, el: HTMLElement, ctx: any) => void | Promise<void>): () => void;
  registerPostProcessor(fn: (el: HTMLElement, ctx: any) => void | Promise<void>): () => void;
}

export interface SettingsView {
  schema: Accessor<PluginSettingField[]>;
  get(key: string): PluginSettingValue | undefined;
  set(key: string, value: PluginSettingValue): void;
}

export interface HostDeps {
  registry: EditorRegistry | null;
  appVersion: string;
  /** Builds the settings tab body. The loader passes a Solid component; tests may omit it. */
  settingsComponent?: (view: SettingsView) => () => JSX.Element;
  initialSettings?: Record<string, PluginSettingValue>;
}

export interface PluginHost {
  api: PluginApi;
  /** Runs every cleanup in reverse order, then disposes the reactive root. Safe to call twice. */
  teardown(): void;
}

function safe(what: string, fn: () => void): void {
  try {
    fn();
  } catch (err) {
    console.error(`${what} failed`, err);
  }
}

export function pluginDir(id: string): string {
  return `${PLUGINS_DIR}/${id}`;
}

/** Builds the API object for one plugin. Everything it registers is tracked for `teardown`. */
export function createPluginHost(app: App, manifest: PluginManifest, deps: HostDeps): PluginHost {
  const id = manifest.id;
  const dir = pluginDir(id);
  const cleanups: (() => void)[] = [];
  let closed = false;
  let owner: ReturnType<typeof getOwner> = null;
  let disposeRoot = () => {};
  createRoot((dispose) => {
    disposeRoot = dispose;
    owner = getOwner();
  });

  const track = (fn: () => void) => {
    cleanups.push(fn);
  };
  const live = (what: string): boolean => {
    if (closed) console.warn(`plugin "${id}": ${what} ignored because the plugin is unloaded`);
    return !closed;
  };
  const report = (what: string, err: unknown) => console.error(`plugin "${id}": ${what} threw`, err);
  const showFailure = (el: HTMLElement, err: unknown) => {
    el.classList.add('plug-error');
    el.textContent = `Plugin "${manifest.name}" failed: ${(err as Error)?.message ?? err}`;
  };
  const fullId = (local: string) => `plugin:${id}:${local}`;

  // Settings
  const [values, setValues] = createSignal<Record<string, PluginSettingValue>>({ ...(deps.initialSettings ?? {}) });
  const [schema, setSchema] = createSignal<PluginSettingField[]>([]);
  const settingListeners: ((key: string, value: PluginSettingValue) => void)[] = [];
  const getSetting = (key: string): PluginSettingValue | undefined => {
    const v = values()[key];
    return v !== undefined ? v : schema().find((f) => f.key === key)?.default;
  };
  const setSetting = (key: string, value: PluginSettingValue) => {
    setValues({ ...untrack(values), [key]: value });
    void app.fs.writeText(`${dir}/settings.json`, JSON.stringify(untrack(values), null, 2)).catch((err) => report('saving settings', err));
    for (const fn of settingListeners) safe(`plugin "${id}" settings listener`, () => fn(key, value));
  };

  // Workspace events need an effect; one effect serves all subscribers.
  const activeFileHandlers = new Set<(path: string | null) => void>();
  let activeFileEffect = false;
  const ensureActiveFileEffect = () => {
    if (activeFileEffect) return;
    activeFileEffect = true;
    runWithOwner(owner, () => {
      let first = true;
      createEffect(() => {
        const path = app.workspace.activeFile();
        if (first) {
          first = false;
          return;
        }
        untrack(() => {
          for (const fn of [...activeFileHandlers]) safe(`plugin "${id}" active-file handler`, () => fn(path));
        });
      });
    });
  };

  const renderCtx = (ctx: { sourcePath: string; addCleanup(fn: () => void): void; getSectionInfo(el: HTMLElement): ReturnType<PluginRenderContext['getSectionInfo']> }): PluginRenderContext => ({
    sourcePath: ctx.sourcePath,
    addCleanup: (fn) => ctx.addCleanup(fn),
    getSectionInfo: (el) => ctx.getSectionInfo(el),
  });

  let statusCount = 0;
  const hostElement = (cls: string) => {
    const el = document.createElement('div');
    el.className = cls;
    return el;
  };
  const mountInto = (el: HTMLElement, mount: () => void | (() => void), extra: (() => void)[] = []) => {
    const cleanupList = [...extra];
    try {
      const c = mount();
      if (typeof c === 'function') cleanupList.push(c);
    } catch (err) {
      report('mount', err);
      showFailure(el, err);
    }
    onCleanup(() => {
      for (const c of cleanupList.reverse()) safe(`plugin "${id}" view cleanup`, c);
    });
  };

  const api: PluginApi = {
    apiVersion: PLUGIN_API_VERSION,
    appVersion: deps.appVersion,
    manifest,
    dir,
    get isMobile() {
      return app.workspace.isMobile();
    },
    app,

    addCommand(cmd) {
      if (!live('addCommand')) return;
      const off = app.commands.register({
        id: `${id}:${cmd.id}`,
        name: `${manifest.name}: ${cmd.name}`,
        icon: cmd.icon,
        hotkeys: cmd.hotkeys,
        run: cmd.run,
        check: cmd.check,
      });
      track(off);
    },

    async loadData<T>() {
      const path = `${dir}/data.json`;
      if (!(await app.fs.stat(path))) return null;
      try {
        return JSON.parse(await app.fs.readText(path)) as T;
      } catch (err) {
        console.warn(`plugin "${id}": data.json is not valid JSON`, err);
        return null;
      }
    },
    async saveData(data) {
      await app.fs.writeText(`${dir}/data.json`, JSON.stringify(data ?? null, null, 2));
    },

    settings: {
      get: ((key: string) => getSetting(key)) as PluginApi['settings']['get'],
      set: setSetting,
      onChange(fn) {
        settingListeners.push(fn);
      },
    },
    addSettingTab(fields, opts) {
      if (!live('addSettingTab')) return;
      setSchema(fields);
      const view: SettingsView = { schema, get: getSetting, set: setSetting };
      const component = deps.settingsComponent?.(view) ?? (() => document.createElement('div'));
      track(app.workspace.registerSettingsTab({ id: `plugin-${id}`, title: opts?.title ?? manifest.name, icon: 'puzzle', section: 'features', order: 200, component }));
    },

    vault: {
      read: (path) => app.vault.read(path),
      async write(path, text) {
        await app.vault.modify(path, text);
      },
      async create(path, text = '') {
        await app.vault.create(path, text);
      },
      exists: (path) => app.vault.exists(path),
      delete: (path) => app.files.delete(path),
      async rename(path, newPath) {
        await app.files.rename(path, newPath);
      },
      markdownFiles: () => app.vault.markdownFiles().map((e) => e.path),
      files: () => app.vault.files().map((e) => e.path),
      async createNote(opts) {
        return (await app.files.createNote(opts)).path;
      },
    },

    metadata: {
      getCache: (path) => app.metadata.getCache(path),
      tags: (path) => app.metadata.allTags(path),
      resolve: (linkText, sourcePath) => app.metadata.resolve(linkText, sourcePath),
      backlinks: (path) => app.metadata.backlinks(path).map((b) => b.source),
      tagCounts: () => app.metadata.tagCounts(),
      ready: app.metadata.ready,
    },

    workspace: {
      activeFile: () => app.workspace.activeFile(),
      activeEditor: () => app.workspace.activeEditor(),
      async openFile(path, opts) {
        await app.workspace.openFile(path, opts);
      },
      openView(type) {
        app.workspace.openView(type);
      },
      registerView(def) {
        if (!live('registerView')) return;
        track(
          app.workspace.registerView({
            type: fullId(def.type),
            extensions: def.extensions,
            icon: def.icon,
            title: () => def.title,
            component: (props) => {
              const el = hostElement('plug-view');
              const cleanups2: (() => void)[] = [];
              const vs = props.leaf.viewState();
              mountInto(el, () => def.mount(el, { file: vs.file, state: vs.state ?? {}, addCleanup: (fn) => cleanups2.push(fn) }), cleanups2);
              return el;
            },
          }),
        );
      },
      registerPane(def) {
        if (!live('registerPane')) return;
        track(
          app.workspace.registerPane({
            id: fullId(def.id),
            title: def.title,
            icon: def.icon,
            side: def.side,
            order: def.order,
            component: () => {
              const el = hostElement('plug-pane');
              mountInto(el, () => def.mount(el));
              return el;
            },
          }),
        );
      },
      addRibbonAction(action) {
        if (!live('addRibbonAction')) return;
        track(app.workspace.registerRibbonAction({ id: fullId(action.id), title: action.title, icon: action.icon, order: action.order, onClick: (ev) => safe(`plugin "${id}" ribbon action`, () => action.onClick(ev)) }));
      },
      addStatusBarItem(opts) {
        const el = document.createElement('span');
        el.className = 'plug-status';
        let off: (() => void) | null = null;
        if (live('addStatusBarItem')) {
          off = app.workspace.registerStatusBarItem({ id: fullId(`status-${++statusCount}`), order: opts?.order, component: () => el });
          track(() => off?.());
        }
        return {
          el,
          setText: (text) => {
            el.textContent = text;
          },
          setTitle: (title) => {
            el.title = title;
          },
          remove: () => {
            off?.();
            off = null;
            el.remove();
          },
        };
      },
      revealPane(local) {
        app.workspace.revealPane(fullId(local));
      },
    },

    registerCodeBlockProcessor(lang, fn: PluginCodeBlockProcessor) {
      if (!live('registerCodeBlockProcessor')) return;
      if (!deps.registry) return void console.warn(`plugin "${id}": the Markdown renderer is unavailable, code block processor "${lang}" not registered`);
      track(
        deps.registry.registerCodeBlockProcessor(lang, (source, el, ctx) => {
          try {
            return Promise.resolve(fn(source, el, renderCtx(ctx))).catch((err) => {
              report(`code block "${lang}"`, err);
              showFailure(el, err);
            });
          } catch (err) {
            report(`code block "${lang}"`, err);
            showFailure(el, err);
          }
        }),
      );
    },
    registerPostProcessor(fn: PluginPostProcessor) {
      if (!live('registerPostProcessor')) return;
      if (!deps.registry) return void console.warn(`plugin "${id}": the Markdown renderer is unavailable, post processor not registered`);
      track(
        deps.registry.registerPostProcessor((el, ctx) => {
          try {
            return Promise.resolve(fn(el, renderCtx(ctx))).catch((err) => report('post processor', err));
          } catch (err) {
            report('post processor', err);
          }
        }),
      );
    },

    on<K extends keyof PluginEvents>(name: K, fn: (...args: PluginEvents[K]) => void): () => void {
      if (!live(`on("${name}")`)) return () => {};
      const call = (...args: unknown[]) => safe(`plugin "${id}" "${name}" handler`, () => (fn as (...a: unknown[]) => void)(...args));
      let off: () => void;
      switch (name) {
        case 'vault:create':
        case 'vault:modify':
        case 'vault:delete':
          off = app.vault.on(name.slice(6) as 'create', (entry) => call(entry.path));
          break;
        case 'vault:rename':
          off = app.vault.on('rename', (entry, old) => call(entry.path, old));
          break;
        case 'metadata:changed':
          off = app.metadata.on('changed', (path) => call(path));
          break;
        case 'metadata:resolved':
          off = app.metadata.on('resolved', () => call());
          break;
        case 'workspace:active-file': {
          const h = (p: string | null) => call(p);
          activeFileHandlers.add(h);
          ensureActiveFileEffect();
          off = () => activeFileHandlers.delete(h);
          break;
        }
        default:
          console.warn(`plugin "${id}": unknown event "${String(name)}"`);
          return () => {};
      }
      track(off);
      return off;
    },
    registerInterval(fn, ms) {
      if (!live('registerInterval')) return;
      const t = setInterval(() => safe(`plugin "${id}" interval`, fn), ms);
      track(() => clearInterval(t));
    },
    registerDomEvent(target, type, fn, opts) {
      if (!live('registerDomEvent')) return;
      const handler = (ev: Event) => safe(`plugin "${id}" "${type}" handler`, () => fn(ev));
      target.addEventListener(type, handler, opts);
      track(() => target.removeEventListener(type, handler, opts));
    },
    addCleanup(fn) {
      if (closed) return safe(`plugin "${id}" cleanup`, fn);
      track(fn);
    },
    notice: (message, opts) => app.ui.notice(message, opts),
  };

  return {
    api,
    teardown() {
      if (closed) return;
      closed = true;
      for (const fn of cleanups.splice(0).reverse()) safe(`plugin "${id}" cleanup`, fn);
      activeFileHandlers.clear();
      disposeRoot();
    },
  };
}
