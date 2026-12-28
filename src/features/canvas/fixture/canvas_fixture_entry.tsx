/**
 * Test page for the canvas view, bundled by tests/e2e/canvas_view.spec.ts. Mounts the view over a
 * mock App backed by MemoryFS, because the full shell is not needed to exercise the canvas.
 */
import { createSignal, type Accessor } from 'solid-js';
import { Dynamic, render } from 'solid-js/web';
import '@/styles/tokens.css';
import '@/styles/base.css';
import '@/styles/primitives.css';
import type { App } from '@/core/app';
import { CommandRegistry } from '@/core/commands';
import { DEFAULT_KEYBINDINGS } from '@/core/keybindings/defaults';
import { MemoryFS } from '@/core/fs/memory';
import { SettingsStore } from '@/core/settings';
import { Vault } from '@/core/vault';
import { platform } from '@/platform/platform';
import type { Leaf, ViewDefinition, ViewState, Workspace } from '@/ui/api';
import { fallbackFileManager, fallbackMetadata, fallbackSearch } from '@/ui/fallbacks';
import { UiImpl, UiLayer } from '@/ui/primitives/ui';
import { canvasFeature } from '../index';

const DIAGRAM = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300" viewBox="0 0 400 300">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2f80ed"/><stop offset="1" stop-color="#8a63d2"/></linearGradient></defs>
<rect width="400" height="300" fill="url(#g)"/>
<g fill="none" stroke="#fff" stroke-opacity=".85" stroke-width="3"><circle cx="120" cy="150" r="56"/><circle cx="200" cy="150" r="56"/><circle cx="280" cy="150" r="56"/></g>
<text x="200" y="262" font-family="sans-serif" font-size="20" fill="#fff" text-anchor="middle">overlap of three ideas</text></svg>`;

function demoCanvas(): string {
  return JSON.stringify(
    {
      nodes: [
        { id: 'grp', type: 'group', x: -420, y: -300, width: 760, height: 560, label: 'Field study', color: '5' },
        { id: 'q', type: 'text', x: -380, y: -240, width: 320, height: 190, text: '# Research question\n\nHow do people **move between notes** when they plan a trip?\n\n- interviews\n- diary study' },
        { id: 'img', type: 'file', file: 'Attachments/diagram.svg', x: -20, y: -240, width: 320, height: 240 },
        { id: 'note', type: 'file', file: 'Notes/Field notes.md', subpath: '#Day two', x: -380, y: 0, width: 360, height: 220, color: '3' },
        { id: 'tip', type: 'text', x: 0, y: 40, width: 300, height: 120, text: 'Follow up with the **three** participants who used maps.', color: '4' },
        { id: 'web', type: 'link', url: 'https://example.com/', x: 440, y: -260, width: 380, height: 280 },
        { id: 'out', type: 'text', x: 440, y: 80, width: 300, height: 150, text: '## Outcome\n\n1. Shared vocabulary\n2. Fewer dead ends', color: '6', customField: { kept: true } },
        { id: 'bad', type: 'link', url: 'javascript:alert(1)', x: 880, y: 80, width: 260, height: 150 },
      ],
      edges: [
        { id: 'e1', fromNode: 'q', fromSide: 'right', toNode: 'img', toSide: 'left', label: 'sketch' },
        { id: 'e2', fromNode: 'note', fromSide: 'right', toNode: 'tip', toSide: 'left', color: '4' },
        { id: 'e3', fromNode: 'img', fromSide: 'right', toNode: 'web', toSide: 'left', toEnd: 'none' },
        { id: 'e4', fromNode: 'tip', fromSide: 'right', toNode: 'out', toSide: 'left', fromEnd: 'arrow', label: 'leads to', color: '6' },
      ],
      futureTopLevel: 1,
    },
    null,
    '\t',
  );
}

function bigCanvas(n: number): string {
  const nodes = [];
  const edges = [];
  const cols = Math.ceil(Math.sqrt(n));
  for (let i = 0; i < n; i++) {
    nodes.push({ id: `n${i}`, type: 'text', x: (i % cols) * 320, y: Math.floor(i / cols) * 220, width: 260, height: 140, text: `## Card ${i}\n\nSome **text** for card ${i}.`, ...(i % 7 === 0 ? { color: String((i % 6) + 1) } : {}) });
    if (i > 0 && i % cols !== 0) edges.push({ id: `e${i}`, fromNode: `n${i - 1}`, fromSide: 'right', toNode: `n${i}`, toSide: 'left' });
  }
  return JSON.stringify({ nodes, edges });
}

async function main() {
  const params = new URLSearchParams(location.search);
  if (params.get('theme') === 'dark') document.documentElement.classList.add('theme-dark');
  else document.documentElement.classList.add('theme-light');
  const big = Number(params.get('n') ?? 0);
  const fs = new MemoryFS('Demo', {
    'Notes/Field notes.md': '# Field notes\n\n## Day one\nQuiet start.\n\n## Day two\nParticipants sketched routes on paper before opening any app.\n\n- Two used **maps** first\n- One wrote a list\n\n## Day three\nWrap up.',
    'Notes/Ideas.md': '# Ideas\n',
    'Attachments/diagram.svg': DIAGRAM,
    'Board.canvas': big ? bigCanvas(big) : demoCanvas(),
    'Empty.canvas': '',
  });
  const vault = new Vault(fs);
  await vault.load();
  const settings = new SettingsStore(fs);
  await settings.load();
  const ui = new UiImpl();
  const views = new Map<string, ViewDefinition>();
  const file = params.get('file') ?? 'Board.canvas';
  const [viewState, setViewState] = createSignal<ViewState>({ type: 'canvas', file, state: {} });
  const leaf: Leaf = {
    id: 'leaf-1',
    viewState,
    setViewState: (s) => setViewState(s),
    patchState: (p) => setViewState({ ...viewState(), state: { ...viewState().state, ...p } }),
    pinned: () => false,
    setPinned: () => {},
    active: () => true,
    canGoBack: () => false,
    canGoForward: () => false,
    goBack: () => {},
    goForward: () => {},
    setViewHistory: () => () => {},
    close: () => {},
    editor: null,
    peekFile: () => null,
    setPeekFile: () => {},
  };
  const opened: string[] = [];
  const mobile: Accessor<boolean> = () => window.matchMedia('(max-width: 700px)').matches;
  ui.isMobile = mobile;
  const workspace = {
    registerView: (def: ViewDefinition) => (views.set(def.type, def), () => views.delete(def.type)),
    registerPane: () => () => {},
    registerRibbonAction: () => () => {},
    registerStatusBarItem: () => () => {},
    registerSettingsTab: () => () => {},
    registerMobileToolbar: () => () => {},
    registerBottomPanel: () => () => {},
    activeLeaf: () => leaf,
    activeFile: () => viewState().file ?? null,
    contextFile: () => viewState().file ?? null,
    activeEditor: () => null,
    leaves: () => [leaf],
    isMobile: mobile,
    openFile: async (path: string) => (opened.push(path), leaf),
    openLink: async (link: string) => (opened.push(link), leaf),
    openView: () => leaf,
    setActiveLeaf: () => {},
    closeLeaf: () => {},
    leavesForFile: () => [leaf],
    revealPane: () => {},
    toggleSidebar: () => {},
    sidebarOpen: () => false,
    recentFiles: () => [],
    saveLayout: () => {},
    loadLayout: () => {},
    deleteLayout: () => {},
    layoutNames: () => [],
  } as unknown as Workspace;
  const app = {
    fs, vault, settings, ui, workspace, platform,
    metadata: fallbackMetadata(vault),
    search: fallbackSearch(vault),
    files: fallbackFileManager(vault, settings, ui),
    commands: new CommandRegistry({ defaults: DEFAULT_KEYBINDINGS }),
  } as App;
  canvasFeature.setup(app);
  // Canvas keys are commands, so the fixture runs the app's keybinding dispatch.
  window.addEventListener('keydown', (e) => app.commands.handleKeydown(e));
  const def = views.get('canvas')!;
  const host = document.getElementById('root')!;
  render(
    () => (
      <>
        <div class="fixture-frame ws-leaf-content" data-type="canvas">
          <Dynamic component={def.component} leaf={leaf} />
        </div>
        <UiLayer ui={ui} />
      </>
    ),
    host,
  );
  (window as unknown as { __canvasFixture: unknown }).__canvasFixture = {
    read: (p: string) => fs.readText(p),
    opened,
    commands: app.commands,
    ready: true,
  };
}

void main();
