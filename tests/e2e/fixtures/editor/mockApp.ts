import { createSignal } from 'solid-js';
import type { App } from '@/core/app';
import { MemoryFS } from '@/core/fs/memory';
import { Vault } from '@/core/vault';
import { CommandRegistry } from '@/core/commands';
import { SettingsStore } from '@/core/settings';
import type { FileCache } from '@/core/metadata/types';
import type { Leaf, ViewDefinition, ViewState, MenuItem } from '@/ui/api';
import { platform } from '@/platform/platform';
import { stem, joinPath, dirname } from '@/core/path';

/** A small App over MemoryFS for exercising the editor without the shell. */
export async function createMockApp(initial: Record<string, string>) {
  const fs = new MemoryFS('Fixture', initial);
  const vault = new Vault(fs);
  await vault.load();
  const settings = new SettingsStore(fs);
  await settings.load();
  const commands = new CommandRegistry();
  const views = new Map<string, ViewDefinition>();
  const opened: string[] = [];
  const [activeLeaf, setActiveLeaf] = createSignal<Leaf | null>(null);
  const [isMobile, setMobile] = createSignal(false);
  const [status, setStatus] = createSignal<{ id: string; component: () => unknown }[]>([]);
  const notices: string[] = [];

  const resolve = (link: string): string | null => {
    const clean = link.replace(/\.md$/i, '');
    for (const e of vault.files()) {
      if (e.path === link || e.path === `${clean}.md` || e.stem.toLowerCase() === clean.toLowerCase() || e.name === link) return e.path;
    }
    return null;
  };
  const cacheOf = (path: string): FileCache | undefined => {
    const e = vault.get(path);
    if (!e) return undefined;
    const text = (fs as unknown as { nodes: Map<string, { data?: Uint8Array }> }).nodes.get(path)?.data;
    const src = text ? new TextDecoder().decode(text) : '';
    const headings: FileCache['headings'] = [];
    let off = 0;
    src.split('\n').forEach((l, i) => {
      const m = /^(#{1,6})\s+(.*)$/.exec(l);
      if (m) headings.push({ heading: m[2], level: m[1].length, pos: { start: off, end: off + l.length, line: i } });
      off += l.length + 1;
    });
    return { links: [], embeds: [], headings, tags: [], blocks: {}, tasks: [], sections: [], footnotes: [], wordCount: 0, charCount: 0 };
  };

  const metadata = {
    on: () => () => {},
    ready: Promise.resolve(),
    start: async () => {},
    dispose() {},
    getCache: cacheOf,
    allTags: () => [],
    aliases: () => [],
    resolve: (p: string) => resolve(p),
    resolvedLinks: new Map(),
    unresolvedLinks: new Map(),
    backlinks: () => [],
    backlinksToUnresolved: () => [],
    tagCounts: () => new Map([['#project', 4], ['#project/alpha', 2], ['#reading', 3]]),
    filesWithTag: () => [],
    propertyNames: () => new Map([['tags', { count: 3, type: 'tags' }], ['status', { count: 2, type: 'text' }], ['due', { count: 1, type: 'date' }]]),
    propertyValues: (n: string) => (n === 'status' ? ['draft', 'done'] : []),
    generateLink: (target: string, _s: string, sub?: string, alias?: string) => `[[${stem(target)}${sub ?? ''}${alias ? '|' + alias : ''}]]`,
  };

  let menuEl: HTMLElement | null = null;
  const closeMenu = () => {
    menuEl?.remove();
    menuEl = null;
  };
  const ui = {
    notice: (m: string) => notices.push(m),
    menu(items: MenuItem[], at: MouseEvent | { x: number; y: number }) {
      closeMenu();
      menuEl = document.createElement('div');
      menuEl.className = 'fixture-menu';
      menuEl.style.cssText = `position:fixed;left:${'clientX' in at ? at.clientX : at.x}px;top:${'clientY' in at ? at.clientY : at.y}px;background:var(--bg-elevated);border:1px solid var(--border);border-radius:8px;padding:4px;z-index:100;font:13px var(--font-interface);box-shadow:var(--shadow-m)`;
      for (const it of items) {
        if (it.type === 'separator') {
          menuEl.appendChild(document.createElement('hr'));
          continue;
        }
        const b = menuEl.appendChild(document.createElement('div'));
        b.textContent = it.label;
        b.className = 'fixture-menu-item';
        b.style.cssText = 'padding:4px 10px;cursor:pointer';
        b.addEventListener('mousedown', (e) => e.preventDefault());
        b.addEventListener('click', () => {
          closeMenu();
          it.onClick?.();
        });
      }
      document.body.appendChild(menuEl);
    },
    confirm: async () => true,
    prompt: async () => null,
    suggest: () => ({ close() {} }),
    modal: () => ({ close() {} }),
    openSettings() {},
  };

  const files = {
    rename: async (p: string, n: string) => {
      await vault.rename(p, n);
      return 0;
    },
    delete: async (p: string) => {
      await vault.delete(p, 'permanent');
      return true;
    },
    newNoteFolder: () => '',
    createNote: async () => vault.create('Untitled.md', ''),
    attachmentPath: (name: string) => name,
    saveAttachment: (name: string, data: Uint8Array, source: string) => vault.create(vault.availablePath(dirname(source), stem(name), name.split('.').pop() ?? ''), data),
    append: async () => {},
    processFrontmatter: async () => {},
  };

  const workspace = {
    registerView(def: ViewDefinition) {
      views.set(def.type, def);
      return () => views.delete(def.type);
    },
    registerPane: () => () => {},
    registerHeaderItem: () => () => {},
    registerRibbonAction: () => () => {},
    registerStatusBarItem(item: { id: string; component: () => unknown }) {
      setStatus((s) => [...s, item]);
      return () => setStatus((s) => s.filter((x) => x !== item));
    },
    registerSettingsTab: () => () => {},
    activeLeaf,
    noteLeaf: activeLeaf,
    activeFile: () => activeLeaf()?.viewState().file ?? null,
    contextFile: () => activeLeaf()?.viewState().file ?? null,
    activeEditor: () => activeLeaf()?.editor ?? null,
    leaves: () => (activeLeaf() ? [activeLeaf()!] : []),
    isMobile,
    openFile: async () => activeLeaf()!,
    openLink: async (link: string) => {
      opened.push(link);
      return null;
    },
    openView: () => activeLeaf()!,
    setActiveLeaf: () => {},
    closeLeaf: () => {},
    leavesForFile: () => [],
    revealPane() {},
    toggleSidebar() {},
    sidebarOpen: () => false,
    saveLayout() {},
    loadLayout() {},
    deleteLayout() {},
    layoutNames: () => [],
  };

  const app = {
    fs,
    vault,
    metadata,
    search: { search: async () => [], validate: () => null },
    files,
    commands,
    settings,
    workspace,
    ui,
    platform,
  } as unknown as App;

  function createLeaf(state: ViewState): Leaf {
    const [vs, setVs] = createSignal<ViewState>(state, { equals: false });
    const leaf: Leaf = {
      id: 'leaf-1',
      viewState: vs,
      setViewState: (s) => setVs(s),
      patchState: (p) => setVs({ ...vs(), state: { ...(vs().state ?? {}), ...p } }),
      pinned: () => false,
      setPinned() {},
      active: () => true,
      canGoBack: () => false,
      canGoForward: () => false,
      goBack() {},
      goForward() {},
      setViewHistory: () => () => {},
      close() {
        (window as unknown as { closed_: boolean }).closed_ = true;
      },
      editor: null,
      peekFile: () => null,
      setPeekFile() {},
    };
    setActiveLeaf(leaf);
    return leaf;
  }

  return { app, views, opened, notices, createLeaf, setMobile, status, joinPath };
}
