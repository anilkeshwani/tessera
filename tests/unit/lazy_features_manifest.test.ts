// @vitest-environment happy-dom
import { beforeAll, describe, expect, test } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createRoot } from 'solid-js';
import type { Feature } from '@/core/app';
import { FEATURES } from '@/features';
import { COMMAND_NAMES, FEATURE_DESCRIPTIONS, TAB_TITLES } from '@/features/featureText';
import { loadFeatureText } from '@/features/lazyFeature';
import { agentLazyFeature } from '@/features/lazyFeatures';
import { hasIcon, iconMarkup, ICONS, loadIcons } from '@/ui/icons';

// The startup icon set, before anything calls `loadIcons`.
const STARTUP_ICONS = new Set(Object.keys(ICONS));

/**
 * Every lazy feature in `src/features/lazyFeatures.ts` stands in for a real feature until the user
 * needs it. These tests run both against a recording app and compare what they register, so a
 * command renamed in the real feature cannot drift from its stub.
 */

function permissive(): any {
  const f: any = function () {};
  return new Proxy(f, {
    get: (_t, k) => (k === 'then' || k === Symbol.toPrimitive ? undefined : k === Symbol.iterator ? function* () {} : permissive()),
    apply: () => permissive(),
    construct: () => permissive(),
    has: () => true,
  });
}

interface Recorded {
  commands: Record<string, unknown>[];
  views: Record<string, unknown>[];
  panes: Record<string, unknown>[];
  ribbon: Record<string, unknown>[];
  status: Record<string, unknown>[];
  tabs: Record<string, unknown>[];
  fileMenus: number;
  error?: string;
}

function record(feature: Feature, overrides: Record<string, unknown> = {}): Recorded {
  const out: Recorded = { commands: [], views: [], panes: [], ribbon: [], status: [], tabs: [], fileMenus: 0 };
  const base = permissive();
  const noop = () => () => {};
  const workspace = new Proxy(base, {
    get(_t, k: string) {
      switch (k) {
        case 'registerView': return (d: any) => (out.views.push({ type: d.type, extensions: d.extensions, icon: d.icon, hasTitle: !!d.title }), noop());
        case 'registerPane': return (d: any) => (out.panes.push({ id: d.id, title: d.title, icon: d.icon, side: d.side, order: d.order }), noop());
        case 'registerRibbonAction': return (d: any) => (out.ribbon.push({ id: d.id, title: d.title, icon: d.icon, order: d.order }), noop());
        case 'registerStatusBarItem': return (d: any) => (out.status.push({ id: d.id, order: d.order }), noop());
        case 'registerSettingsTab': return (d: any) => (out.tabs.push({ id: d.id, title: d.title, icon: d.icon, section: d.section, order: d.order }), noop());
        case 'registerFileMenu': return () => (out.fileMenus++, noop());
        default: return (overrides.workspace as Record<string, unknown> | undefined)?.[k] ?? base[k];
      }
    },
  });
  const commands = new Proxy(base, {
    get(_t, k: string) {
      if (k === 'register') return (c: any) => (out.commands.push({ id: c.id, name: c.name, icon: c.icon, hotkeys: c.hotkeys, hidden: c.hidden, conditional: !!c.check }), noop());
      return base[k];
    },
  });
  const app = new Proxy(base, { get: (_t, k: string) => (k === 'workspace' ? workspace : k === 'commands' ? commands : overrides[k] ?? base[k]) });
  let teardown: void | (() => void) = undefined;
  try {
    teardown = feature.setup(app);
  } catch (err) {
    out.error = String(err);
  }
  if (typeof teardown === 'function') teardown();
  const byId = (a: any, b: any) => String(a.id ?? a.type).localeCompare(String(b.id ?? b.type));
  for (const k of ['commands', 'views', 'panes', 'ribbon', 'status', 'tabs'] as const) out[k].sort(byId);
  return out;
}

// The real features, loaded the way the stubs load them.
const REAL: Record<string, () => Promise<Feature>> = {
  home: async () => (await import('@/features/home')).homeFeature,
  pdf: async () => (await import('@/features/pdf')).pdfFeature,
  attachments: async () => (await import('@/features/attachments')).attachmentsFeature,
  search: async () => (await import('@/features/panes/search')).searchFeature,
  bookmarks: async () => (await import('@/features/panes/bookmarks')).bookmarksFeature,
  backlinks: async () => (await import('@/features/panes/backlinks')).backlinksFeature,
  'outgoing-links': async () => (await import('@/features/panes/outgoing')).outgoingLinksFeature,
  'tags-view': async () => (await import('@/features/panes/tags')).tagsFeature,
  outline: async () => (await import('@/features/panes/outline')).outlineFeature,
  tasks: async () => (await import('@/features/panes/tasks')).tasksFeature,
  'properties-view': async () => (await import('@/features/panes/properties')).propertiesFeature,
  'footnotes-view': async () => (await import('@/features/panes/footnotes')).footnotesFeature,
  bases: async () => (await import('@/features/bases')).basesLazyImpl,
  canvas: async () => (await import('@/features/canvas')).canvasFeature,
  graph: async () => (await import('@/features/graph/feature')).graphFeature,
  diagrams: async () => (await import('@/features/diagrams')).diagramsFeature,
  sync: async () => (await import('@/features/sync')).syncFeature,
  'daily-notes': async () => (await import('@/features/workflow/daily')).dailyNotesFeature,
  templates: async () => (await import('@/features/workflow/templates')).templatesFeature,
  'unique-note': async () => (await import('@/features/workflow/unique')).uniqueNoteFeature,
  'note-composer': async () => (await import('@/features/workflow/composer')).noteComposerFeature,
  'random-note': async () => (await import('@/features/workflow/random')).randomNoteFeature,
  'file-recovery': async () => (await import('@/features/workflow/recovery')).fileRecoveryFeature,
  workspaces: async () => (await import('@/features/workflow/workspaces')).workspacesFeature,
  slides: async () => (await import('@/features/workflow/slides')).slidesFeature,
  'audio-recorder': async () => (await import('@/features/workflow/audio')).audioRecorderFeature,
  'read-aloud': async () => (await import('@/features/readAloud')).readAloudFeature,
  'web-viewer': async () => (await import('@/features/workflow/webviewer')).webViewerFeature,
  'import-export': async () => (await import('@/features/workflow/importexport')).importExportFeature,
  plugins: async () => (await import('@/features/customize/plugins')).pluginsFeature,
  'obsidian-import': async () => (await import('@/features/customize/obsidianImport')).obsidianImportFeature,
  encryption: async () => (await import('@/features/encryption')).encryptionFeature,
};

// The agent is in `FEATURES` only in the Electron build and registers only where its bridge exists.
function withAgentBridge<T>(fn: () => T): T {
  const w = window as unknown as { tesseraNative?: unknown };
  w.tesseraNative = { agent: { probe: async () => ({ found: false, git: false, sandbox: false }) } };
  try {
    return fn();
  } finally {
    delete w.tesseraNative;
  }
}

describe('lazy feature stubs', () => {
  // Stub command names and tab titles come from the deferred text table.
  beforeAll(async () => {
    await loadFeatureText();
  });

  test('the deferred text table has no entry that no stub uses', () => {
    const commands = new Set<string>();
    const tabs = new Set<string>();
    for (const f of [...FEATURES, agentLazyFeature()]) {
      const r = withAgentBridge(() => createRoot((dispose) => {
        try {
          return record(f, { fs: { kind: 'local', name: 'v', absolutePath: () => '/v' }, settings: { store: { files: {}, features: {} }, data: (_key: string, fallback: unknown) => fallback } });
        } finally {
          dispose();
        }
      }));
      for (const c of r.commands) commands.add(c.id as string);
      for (const t of r.tabs) tabs.add(t.id as string);
    }
    expect(Object.keys(COMMAND_NAMES).filter((id) => !commands.has(id))).toEqual([]);
    expect(Object.keys(TAB_TITLES).filter((id) => !tabs.has(id))).toEqual([]);
  });

  test('every lazy feature id appears once in FEATURES', () => {
    const ids = FEATURES.map((f) => f.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of Object.keys(REAL)) expect(ids, id).toContain(id);
  });

  test('agent stub matches the real feature', async () => {
    const real = (await import('@/features/agent')).agentFeature;
    const stub = agentLazyFeature();
    expect({ name: stub.name, description: FEATURE_DESCRIPTIONS.agent, defaultOn: stub.defaultOn }).toEqual({ name: real.name, description: real.description, defaultOn: real.defaultOn });
    const overrides = { fs: { kind: 'local', name: 'v', absolutePath: () => '/v', vault: { id: 'v' } }, settings: { store: {}, data: (_key: string, fallback: unknown) => fallback } };
    const [r, s] = withAgentBridge(() => [record(real, overrides), record(stub, overrides)]);
    expect(r.error).toBeUndefined();
    expect(s).toEqual(r);
    expect(STARTUP_ICONS.has('sparkles')).toBe(true);
  });

  for (const [id, load] of Object.entries(REAL)) {
    test(`${id} stub matches the real feature`, async () => {
      const real = await load();
      const stub = FEATURES.find((f) => f.id === id)!;
      expect({ name: stub.name, description: FEATURE_DESCRIPTIONS[id], defaultOn: stub.defaultOn, core: stub.core }).toEqual({
        name: real.name,
        description: real.description,
        defaultOn: real.defaultOn,
        core: real.core,
      });
      const r = record(real);
      const s = record(stub);
      expect(s.error).toBeUndefined();
      if (id === 'plugins') {
        // The real setup needs a working vault before it registers anything, so check the stub against the known list.
        expect(s.commands.map((c) => c.id)).toEqual(['plugins:open-folder', 'plugins:reload']);
        expect(s.tabs).toEqual([{ id: 'plugins', title: 'Plugins', icon: 'puzzle', section: 'options', order: 33 }]);
        return;
      }
      expect(s.commands).toEqual(r.commands);
      expect(s.views).toEqual(r.views);
      expect(s.panes).toEqual(r.panes);
      expect(s.ribbon).toEqual(r.ribbon);
      expect(s.status).toEqual(r.status);
      expect(s.tabs).toEqual(r.tabs);
      expect(s.fileMenus).toBe(r.fileMenus);
    });
  }
});

describe('pane icons', () => {
  test('every sidebar, tab and ribbon icon a feature declares is in the startup set', () => {
    // These show in the first frame, before the rest of the icons load.
    const missing: string[] = [];
    for (const f of FEATURES) {
      const r = createRoot((dispose) => {
        try {
          return record(f, {
            fs: { stat: async () => null },
            settings: { store: { files: {}, features: {} }, data: (_key: string, fallback: unknown) => fallback },
            workspace: { activeFile: () => null },
          });
        } finally {
          dispose();
        }
      });
      for (const d of [...r.panes, ...r.views, ...r.ribbon]) {
        const icon = d.icon as string | undefined;
        if (icon && !STARTUP_ICONS.has(icon)) missing.push(`${f.id}: ${icon}`);
      }
    }
    expect(missing).toEqual([]);
  });

  test('uses distinct registered icons for the four panes and all properties', async () => {
    await loadIcons();
    const features = FEATURES.filter((f) => ['file-explorer', 'graph', 'outline', 'properties-view'].includes(f.id));
    const expected: Record<string, string> = {
      'file-explorer': 'files',
      localgraph: 'local-graph',
      outline: 'document-outline',
      'file-properties': 'file-properties',
      'all-properties': 'properties',
    };
    const panes = features.flatMap((f) => {
      const result = createRoot((dispose) => {
        try {
          return record(f, {
            fs: { stat: async () => null },
            settings: { store: { files: {} }, data: (_key: string, fallback: unknown) => fallback },
            workspace: { activeFile: () => null },
          });
        } finally {
          dispose();
        }
      });
      expect(result.error, f.id).toBeUndefined();
      return result.panes;
    });
    for (const [id, icon] of Object.entries(expected)) {
      expect(panes.find((p) => p.id === id), id).toMatchObject({ icon });
      expect(hasIcon(icon), icon).toBe(true);
    }
    expect(new Set(Object.values(expected).map(iconMarkup)).size).toBe(5);
  });

  test('reserves branch icons for source control', () => {
    const violations: string[] = [];
    let sourceControl = false;
    const scan = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) scan(path);
        else if (/\.tsx?$/.test(path) && !path.startsWith('src/features/git/') && path !== 'src/ui/icons.ts' && path !== 'src/ui/iconsMore.ts') {
          const source = readFileSync(path, 'utf8');
          for (const line of source.split('\n')) {
            if (!/['"]git-(?:branch|fork)['"]/.test(line)) continue;
            if (path === 'src/features/lazyFeatures.ts' && /id: 'git', title: 'Source control'/.test(line)) {
              sourceControl = true;
              continue;
            }
            violations.push(`${path}: ${line.trim()}`);
          }
        }
      }
    };
    scan('src');
    expect(violations).toEqual([]);
    expect(sourceControl).toBe(true);
  });
});
