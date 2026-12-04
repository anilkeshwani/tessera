/**
 * Browser fixture for tests/e2e/graph_*.spec.ts: mounts the graph surfaces over a mock App with
 * a synthetic vault, without the app shell. Not imported by the app.
 */
import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import type { App } from '@/core/app';
import { CommandRegistry } from '@/core/commands';
import { Emitter } from '@/core/events';
import { MemoryFS } from '@/core/fs/memory';
import type { MetadataCache, MetadataEvents } from '@/core/metadata/types';
import { SettingsStore } from '@/core/settings';
import { Vault } from '@/core/vault';
import { platform } from '@/platform/platform';
import type { Leaf, MenuItem, UiApi, Workspace } from '@/ui/api';
import { fallbackSearch } from '@/ui/fallbacks';
import { GraphSurface, LocalGraph } from '../GraphView';
import { GraphSettingsPane } from '../GraphSettingsPane';
import { GraphSettingsHub } from '../settingsHub';
import '@/styles/tokens.css';
import '@/styles/primitives.css';
import '@/styles/panes.css';

interface SyntheticVault {
  files: Record<string, string>;
  resolved: Map<string, Map<string, number>>;
  unresolved: Map<string, Map<string, number>>;
  tags: Map<string, string[]>;
}

const TOPICS = ['Cognition', 'Gardening', 'Typography', 'Astronomy', 'Cooking', 'Music theory', 'Systems', 'Travel'];
const WORDS = ['notes', 'ideas', 'patterns', 'questions', 'sketch', 'reading', 'log', 'principles', 'methods', 'review', 'draft', 'index', 'sources', 'outline', 'study', 'journal'];

function rng(seed: number) {
  return () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

/** A clustered vault: each topic has a hub, members link to their hub and to each other, a few bridge topics. */
export function clusteredVault(n: number, seed = 7): SyntheticVault {
  const rand = rng(seed);
  const files: Record<string, string> = {};
  const resolved = new Map<string, Map<string, number>>();
  const unresolved = new Map<string, Map<string, number>>();
  const tags = new Map<string, string[]>();
  const topics = TOPICS.length;
  const paths: string[] = [];
  const topicOf: number[] = [];
  for (let t = 0; t < topics; t++) {
    const p = `${TOPICS[t]}/${TOPICS[t]}.md`;
    paths.push(p);
    topicOf.push(t);
  }
  for (let i = topics; i < n; i++) {
    const t = Math.floor(rand() * topics);
    const name = `${TOPICS[t]} ${WORDS[Math.floor(rand() * WORDS.length)]} ${i}`;
    paths.push(`${TOPICS[t]}/${name}.md`);
    topicOf.push(t);
  }
  const byTopic: number[][] = Array.from({ length: topics }, () => []);
  paths.forEach((_, i) => byTopic[topicOf[i]].push(i));
  const link = (a: number, b: number) => {
    if (a === b) return;
    let m = resolved.get(paths[a]);
    if (!m) resolved.set(paths[a], (m = new Map()));
    m.set(paths[b], (m.get(paths[b]) ?? 0) + 1);
  };
  for (let i = topics; i < n; i++) {
    const t = topicOf[i];
    if (rand() < 0.85) link(i, t);
    const peers = byTopic[t];
    const k = 1 + Math.floor(rand() * 2.2);
    for (let j = 0; j < k; j++) link(i, peers[Math.floor(Math.pow(rand(), 1.6) * peers.length)]);
    if (rand() < 0.06) link(i, Math.floor(rand() * n));
    if (rand() < 0.04) unresolved.set(paths[i], new Map([[`Someday ${WORDS[Math.floor(rand() * WORDS.length)]}`, 1]]));
    if (rand() < 0.12) tags.set(paths[i], [`#${TOPICS[t].toLowerCase().replace(/\s+/g, '-')}`]);
  }
  for (let t = 0; t < topics; t++) link(t, (t + 1) % topics);
  // A few orphans and attachments.
  for (let i = 0; i < Math.max(2, n / 60); i++) paths.push(`Inbox/Loose thought ${i}.md`);
  for (let i = 0; i < Math.max(2, n / 80); i++) {
    const p = `Attachments/figure-${i}.png`;
    files[p] = 'png';
    link(Math.floor(rand() * n), paths.length);
    paths.push(p);
  }
  for (const p of paths) if (!(p in files)) files[p] = `# ${p}`;
  return { files, resolved, unresolved, tags };
}

/** Uniform random graph with exactly `edges` links, for the performance target. */
export function randomVault(n: number, edges: number, seed = 3): SyntheticVault {
  const rand = rng(seed);
  const files: Record<string, string> = {};
  const paths: string[] = [];
  for (let i = 0; i < n; i++) {
    const p = `F${i % 50}/Note ${i}.md`;
    paths.push(p);
    files[p] = '';
  }
  const resolved = new Map<string, Map<string, number>>();
  let made = 0;
  while (made < edges) {
    const a = Math.floor(rand() * n);
    // Mostly local links (nearby indices) give the layout real structure.
    const b = rand() < 0.8 ? (a + 1 + Math.floor(rand() * 40)) % n : Math.floor(Math.pow(rand(), 3) * n);
    if (a === b) continue;
    let m = resolved.get(paths[a]);
    if (!m) resolved.set(paths[a], (m = new Map()));
    if (m.has(paths[b])) continue;
    m.set(paths[b], 1);
    made++;
  }
  return { files, resolved, unresolved: new Map(), tags: new Map() };
}

function mockMetadata(v: SyntheticVault): MetadataCache & { fire(): void } {
  const em = new Emitter<MetadataEvents>();
  return {
    on: (name, fn) => em.on(name, fn),
    ready: Promise.resolve(),
    start: async () => {},
    dispose() {},
    getCache: () => undefined,
    allTags: (p) => v.tags.get(p) ?? [],
    aliases: () => [],
    resolve: () => null,
    resolvedLinks: v.resolved,
    unresolvedLinks: v.unresolved,
    backlinks: () => [],
    backlinksToUnresolved: () => [],
    tagCounts: () => new Map(),
    filesWithTag: () => [],
    propertyNames: () => new Map(),
    propertyValues: () => [],
    generateLink: (t) => `[[${t}]]`,
    fire: () => em.emit('resolved'),
  };
}

function mockUi(): UiApi {
  let menuEl: HTMLElement | null = null;
  const close = () => {
    menuEl?.remove();
    menuEl = null;
  };
  return {
    notice: (m) => console.log('notice', m),
    menu(items: MenuItem[], at) {
      close();
      const p = at instanceof MouseEvent ? { x: at.clientX, y: at.clientY } : at;
      menuEl = document.createElement('div');
      menuEl.className = 'fx-mock-menu';
      menuEl.style.cssText = `position:fixed;left:${p.x}px;top:${p.y}px;z-index:99;min-width:200px;padding:4px;background:var(--bg-elevated);border:1px solid var(--border);border-radius:var(--radius-m);box-shadow:var(--shadow-l);font:13px var(--font-interface);color:var(--text-normal)`;
      for (const it of items) {
        const row = document.createElement('div');
        if (it.type === 'separator') row.style.cssText = 'height:1px;margin:4px 6px;background:var(--border)';
        else {
          row.textContent = it.label;
          row.style.cssText = 'padding:6px 10px;border-radius:4px;cursor:pointer';
          row.onclick = () => {
            close();
            it.onClick?.();
          };
        }
        menuEl.appendChild(row);
      }
      document.body.appendChild(menuEl);
      setTimeout(() => document.addEventListener('pointerdown', (e) => !menuEl?.contains(e.target as Node) && close(), { once: true }));
    },
    confirm: async () => true,
    prompt: async () => null,
    suggest: () => ({ close() {} }),
    modal: () => ({ close() {} }),
    openSettings() {},
  };
}

export async function createApp(v: SyntheticVault) {
  const fs = new MemoryFS('Fixture', v.files);
  const vault = new Vault(fs);
  await vault.load();
  const settings = new SettingsStore(fs);
  const metadata = mockMetadata(v);
  const [active, setActive] = createSignal<string | null>(null);
  const opened: string[] = [];
  const revealed: string[] = [];
  const workspace = {
    revealPane: (id: string) => void revealed.push(id),
    openView: (type: string) => void opened.push(`view:${type}`),
    activeFile: active,
    recentFiles: () => [] as string[],
    isMobile: () => document.body.classList.contains('is-mobile'),
    openFile: async (path: string) => {
      opened.push(path);
      return null as never;
    },
    openLink: async (path: string) => {
      opened.push(`link:${path}`);
      return null;
    },
  } as unknown as Workspace;
  const app = {
    fs, vault, metadata, settings, workspace, platform,
    search: fallbackSearch(vault),
    commands: new CommandRegistry(),
    ui: mockUi(),
    files: {} as App['files'],
  } as App;
  return { app, setActive, opened, revealed, metadata };
}

const STYLE = `
html, body { margin: 0; height: 100%; background: var(--bg-primary); }
#root { position: fixed; inset: 0; display: flex; }
#main { flex: 1; position: relative; min-width: 0; }
#side { width: 300px; position: relative; border-left: 1px solid var(--border); display: none; }
body.with-side #side { display: block; }
#settings { width: 300px; position: relative; border-left: 1px solid var(--border); background: var(--bg-secondary); display: none; overflow: hidden; }
body.with-settings #settings { display: block; }
`;

async function mount(opts: { kind: 'clustered' | 'random'; n: number; edges?: number; dark?: boolean; noWebGL?: boolean; renderer?: 'webgl' | 'canvas'; side?: boolean; mobile?: boolean; settings?: boolean }) {
  if (opts.noWebGL) {
    const orig = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
      if (type === 'webgl2') return null;
      return (orig as (...a: unknown[]) => unknown).call(this, type, ...rest);
    } as typeof orig;
  }
  if (opts.renderer) localStorage.setItem('tessera:graph-renderer', opts.renderer);
  else localStorage.removeItem('tessera:graph-renderer');
  document.documentElement.classList.toggle('theme-dark', !!opts.dark);
  document.documentElement.classList.toggle('theme-light', !opts.dark);
  document.body.classList.toggle('is-mobile', !!opts.mobile);
  document.body.classList.toggle('with-side', !!opts.side);
  document.body.classList.toggle('with-settings', !!opts.settings);
  const style = document.createElement('style');
  style.textContent = STYLE;
  document.head.appendChild(style);
  document.body.innerHTML = '<div id="root"><div id="main"></div><div id="side"></div><div id="settings"></div></div>';
  const v = opts.kind === 'clustered' ? clusteredVault(opts.n) : randomVault(opts.n, opts.edges ?? opts.n * 3);
  const env = await createApp(v);
  const hub = new GraphSettingsHub(env.app);
  const [mainActive, setMainActive] = createSignal(true);
  let state = {};
  const leaf = { id: 'fixture-main', active: mainActive, viewState: () => ({ type: 'graph', state }), patchState: (patch: object) => { state = { ...state, ...patch }; } } as unknown as Leaf;
  render(() => <GraphSurface app={env.app} mode="global" leaf={opts.settings ? leaf : undefined} hub={opts.settings ? hub : undefined} />, document.getElementById('main')!);
  if (opts.side) {
    env.setActive(Object.keys(v.files).find((p) => p.endsWith('/Cognition.md')) ?? null);
    render(() => <LocalGraph app={env.app} compact hub={opts.settings ? hub : undefined} />, document.getElementById('side')!);
  }
  if (opts.settings) render(() => <GraphSettingsPane app={env.app} hub={hub} />, document.getElementById('settings')!);
  Object.assign(env, { hub, setMainActive });
  (window as unknown as { __env: unknown }).__env = env;
  return { files: Object.keys(v.files).length };
}

(window as unknown as { __graphFixture: unknown }).__graphFixture = { mount };
