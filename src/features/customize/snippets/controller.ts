import { createEffect, createSignal, untrack, type Accessor } from 'solid-js';
import type { App } from '@/core/app';
import { OBSIDIAN_DIR, SNIPPETS_DIR, baseName, isSafeName, listEntries, readOptional } from '../shared';

export interface SnippetInfo {
  /** Value stored in `settings.appearance.snippets`: "name" or "obsidian:name". */
  key: string;
  name: string;
  source: 'vault' | 'obsidian';
  path: string;
}

export interface SnippetController {
  snippets: Accessor<SnippetInfo[]>;
  /** Enabled keys, in settings order. */
  enabled: Accessor<string[]>;
  setEnabled(key: string, on: boolean): void;
  reload(): Promise<void>;
  /** Creates `.tessera/snippets/<name>.css` from the template and enables it. Returns the key. */
  create(name: string): Promise<string>;
  dispose(): void;
}

const controllers = new WeakMap<App, SnippetController>();
export function snippetController(app: App): SnippetController | undefined {
  return controllers.get(app);
}

export function snippetTemplate(name: string): string {
  return `/* ${name}
 * A Tessera CSS snippet. Turn it on under Settings, CSS snippets.
 *
 * Override color and font tokens for each color scheme:
 *   .theme-light { --bg-primary: #fffdf8; }
 *   .theme-dark  { --bg-primary: #1b1c1f; }
 *
 * Target a note with a "cssclasses" property, for example cssclasses: [wide]:
 *   .wide { --line-width: 70rem; }
 */

`;
}

export async function discoverSnippets(app: App): Promise<SnippetInfo[]> {
  const scan = async (folder: string, source: SnippetInfo['source']): Promise<SnippetInfo[]> => {
    const out: SnippetInfo[] = [];
    for (const e of await listEntries(app.fs, folder)) {
      const file = baseName(e.path);
      if (e.stat.type !== 'file' || !file.toLowerCase().endsWith('.css')) continue;
      const name = file.slice(0, -4);
      if (isSafeName(name)) out.push({ key: source === 'obsidian' ? `obsidian:${name}` : name, name, source, path: e.path });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  };
  const [vault, obsidian] = await Promise.all([scan(SNIPPETS_DIR, 'vault'), scan(`${OBSIDIAN_DIR}/snippets`, 'obsidian')]);
  return [...vault, ...obsidian];
}

/** Must run inside the feature's reactive root. `host` is the container that holds the style elements. */
export function createSnippetController(app: App, host: HTMLElement): SnippetController {
  const [snippets, setSnippets] = createSignal<SnippetInfo[]>([]);
  const [loaded, setLoaded] = createSignal(false);
  const cache = new Map<string, string>();
  const elements = new Map<string, HTMLStyleElement>();
  const warned = new Set<string>();
  let token = 0;
  let disposed = false;
  const enabled = () => app.settings.store.appearance.snippets;

  async function refresh(): Promise<void> {
    try {
      setSnippets(await discoverSnippets(app));
    } catch (err) {
      console.warn('could not list snippets', err);
    }
    setLoaded(true);
  }

  async function apply(wanted: SnippetInfo[]): Promise<void> {
    const t = ++token;
    const texts = await Promise.all(
      wanted.map(async (s) => {
        if (!cache.has(s.key)) {
          const [raw, { prepareCss }] = await Promise.all([readOptional(app.fs, s.path), import('../themes/css')]);
          const { css, removed, refused } = prepareCss(raw ?? '');
          if ((refused || removed.length) && !warned.has(s.key)) {
            warned.add(s.key);
            console.warn(`snippet "${s.name}": ${refused ? 'refused' : `removed ${removed.length} external reference(s)`}`, removed);
            app.ui.notice(
              refused
                ? `Snippet "${s.name}" was not applied: this browser cannot check stylesheets for remote resources.`
                : `Snippet "${s.name}" asked to load remote or external resources. Tessera removed ${removed.length}.`,
              { kind: 'error' },
            );
          }
          cache.set(s.key, css);
        }
        return cache.get(s.key)!;
      }),
    );
    if (disposed || t !== token) return;
    const keys = new Set(wanted.map((s) => s.key));
    for (const [k, el] of elements) {
      if (!keys.has(k)) {
        el.remove();
        elements.delete(k);
      }
    }
    wanted.forEach((s, i) => {
      let el = elements.get(s.key);
      if (!el) {
        el = document.createElement('style');
        el.dataset.snippet = s.key;
        elements.set(s.key, el);
      }
      if (el.textContent !== texts[i]) el.textContent = texts[i];
    });
    const desired = wanted.map((s) => elements.get(s.key)!);
    const current = [...host.querySelectorAll<HTMLStyleElement>('style[data-snippet]')];
    if (desired.length !== current.length || desired.some((el, i) => el !== current[i])) host.append(...desired);
  }

  void refresh();
  createEffect(() => {
    if (!loaded()) return;
    const on = new Set(enabled());
    const list = snippets();
    const wanted = list.filter((s) => on.has(s.key));
    untrack(() => void apply(wanted));
  });

  let lastFocus = 0;
  const onFocus = () => {
    if (Date.now() - lastFocus < 1500) return;
    lastFocus = Date.now();
    void controller.reload();
  };
  window.addEventListener('focus', onFocus);

  const controller: SnippetController = {
    snippets,
    enabled,
    setEnabled(key, on) {
      const cur = untrack(enabled);
      const next = on ? (cur.includes(key) ? cur : [...cur, key]) : cur.filter((k) => k !== key);
      app.settings.set('appearance', 'snippets', next);
    },
    async reload() {
      cache.clear();
      await refresh();
      // The effect only reruns when the list changes, so reapply for edited file contents.
      await apply(untrack(snippets).filter((s) => untrack(enabled).includes(s.key)));
    },
    async create(name) {
      name = name.trim().replace(/\.css$/i, '');
      if (!isSafeName(name)) throw new Error('Use a file name without slashes or a leading dot');
      const path = `${SNIPPETS_DIR}/${name}.css`;
      if (await app.fs.stat(path)) throw new Error(`"${name}.css" already exists`);
      await app.fs.writeText(path, snippetTemplate(name));
      await refresh();
      controller.setEnabled(name, true);
      return name;
    },
    dispose() {
      disposed = true;
      window.removeEventListener('focus', onFocus);
      for (const el of elements.values()) el.remove();
      elements.clear();
    },
  };
  controllers.set(app, controller);
  return controller;
}
