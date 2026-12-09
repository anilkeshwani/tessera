import { createComponent, lazy } from 'solid-js';
import type { App, Feature } from '@/core/app';
import type { DiagramContext, DiagramUiHandle } from './context';
import { diagramCommands, STOCK_ACTIONS } from './commandTable';
import { disposeSpareEngine } from './engine';
import { compareViewDefinition, compareWithFile } from './diff/compare';
import type { DiagramSession } from './session';

/** The XML of a new, empty diagram: one page, stored uncompressed so Git diffs stay readable. */
export const NEW_DIAGRAM =
  '<mxfile host="Tessera">\n  <diagram id="page-1" name="Page 1">\n    <mxGraphModel grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="0" pageScale="1" math="0" shadow="0">\n      <root>\n        <mxCell id="0" />\n        <mxCell id="1" parent="0" />\n      </root>\n    </mxGraphModel>\n  </diagram>\n</mxfile>\n';

type Act = (s: DiagramSession, ui: DiagramUiHandle | undefined) => unknown;

const call = (method: string, ...args: unknown[]): Act => (s) => (s.engine.call as (m: string, ...a: unknown[]) => Promise<unknown>)(method, ...args);
const action = (name: string): Act => call('action', name);

async function importForeign(session: DiagramSession): Promise<void> {
  const file = await new Promise<File | null>((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.vsdx,.vssx,.vsd,.gliffy,.json';
    input.hidden = true;
    const finish = () => {
      input.remove();
      resolve(input.files?.[0] ?? null);
    };
    input.addEventListener('change', finish, { once: true });
    input.addEventListener('cancel', finish, { once: true });
    document.body.append(input);
    input.click();
  });
  if (!file) return;
  const ext = file.name.split('.').pop()?.toLowerCase();
  const visio = ext === 'vsdx' || ext === 'vssx' || ext === 'vsd';
  if (!visio && ext !== 'gliffy' && ext !== 'json') throw new Error('Choose a Visio, Gliffy or Lucidchart file.');
  const kind = visio ? 'visio' : ext === 'gliffy' ? 'gliffy' : 'lucid';
  const data = visio ? await file.arrayBuffer() : await file.text();
  const { xml } = await session.engine.call('importForeign', kind, file.name, data);
  await session.engine.call('insertXml', xml);
}

/** What each diagram command does; ids and names come from `commandTable.ts`. */
const ACTS: Record<string, Act> = {
  ...Object.fromEntries(Object.entries(STOCK_ACTIONS).map(([id, name]) => [id, action(name)])),
  'compare-with-file': (s) => compareWithFile(s.app, s.path),
  undo: action('undo'),
  redo: action('redo'),
  'select-all': action('selectAll'),
  duplicate: action('duplicate'),
  group: action('group'),
  ungroup: action('ungroup'),
  delete: action('delete'),
  'edit-label': call('editLabel'),
  'bring-to-front': action('toFront'),
  'send-to-back': action('toBack'),
  'copy-style': call('copyStyle'),
  'paste-style': call('pasteStyle'),
  'format-painter': (s) => call('formatPainter', !s.painter())(s, undefined),
  'zoom-in': call('zoom', 'in'),
  'zoom-out': call('zoom', 'out'),
  'zoom-to-fit': call('zoom', 'fit'),
  'zoom-to-selection': call('zoom', 'selection'),
  'reset-zoom': call('zoom', 'reset'),
  'select-tool': call('setTool', 'select'),
  'hand-tool': call('setTool', 'pan'),
  'insert-rectangle': (s) => import('./DiagramView').then((m) => s.engine.call('insert', m.BASIC.rect, null)),
  'insert-ellipse': (s) => import('./DiagramView').then((m) => s.engine.call('insert', m.BASIC.ellipse, null)),
  'insert-text': call('insertText', null),
  'insert-note': (s) => import('./DiagramView').then((m) => s.engine.call('insert', m.BASIC.note, null)),
  'insert-container': (s) => import('./DiagramView').then((m) => s.engine.call('insert', m.BASIC.container, null)),
  'insert-table': call('insertTable', 3, 3, null),
  'import-foreign': importForeign,
  'insert-mermaid': (s) => import('./ui/ArrangeDialogs').then((m) => m.openInsertMermaid(s)),
  'arrange-layout': (s) => import('./ui/ArrangeDialogs').then((m) => m.openArrangeLayout(s)),
  'route-around': (s) => s.engine.call('route', 'around-shapes'),
  'tidy-connectors': (s) => s.engine.call('route', 'tidy'),
  'toggle-library': (_s, ui) => ui?.toggleLibrary(),
  find: (_s, ui) => ui?.toggleFind(true),
  'toggle-layers': (_s, ui) => ui?.toggleLayers(),
  'toggle-minimap': (_s, ui) => ui?.toggleMinimap(),
  'toggle-style-panel': (_s, ui) => ui?.toggleInspector(),
  export: (_s, ui) => ui?.openExport(),
  'copy-as-mermaid': (_s, ui) => ui?.openMermaid(),
  'edit-source': action('editDiagram'),
};

export const diagramsFeature: Feature = {
  id: 'diagrams',
  name: 'Diagrams',
  description: 'Draw diagrams in .drawio files.',
  defaultOn: true,
  setup(app: App) {
    const ctx: DiagramContext = { app, sessions: new Map(), ui: new Map() };
    const View = lazy(() => import('./DiagramView'));
    // A key acts on the diagram that has focus, which need not be the active leaf.
    const focused = (): string | null => {
      const host = document.activeElement?.closest<HTMLElement>('.ws-leaf-content');
      if (host?.dataset.type === 'diagram' && host.dataset.leaf) return host.dataset.leaf;
      const leaf = app.workspace.activeLeaf();
      return leaf && leaf.viewState().type === 'diagram' ? leaf.id : null;
    };

    const off = [
      app.workspace.registerView({
        type: 'diagram',
        extensions: ['drawio', 'dio', 'drawio.xml', 'drawio.svg', 'drawio.png'],
        icon: 'workflow',
        component: (props) => createComponent(View, { app, ctx, leaf: props.leaf }),
      }),
      app.workspace.registerView(compareViewDefinition(app)),
      app.commands.register({
        id: 'diagrams:new',
        name: 'Create new diagram',
        icon: 'workflow',
        run: async () => {
          const folder = app.files.newNoteFolder(app.workspace.activeFile());
          const path = app.vault.availablePath(folder, 'Untitled diagram', 'drawio');
          await app.vault.create(path, NEW_DIAGRAM);
          await app.workspace.openFile(path);
        },
      }),
      ...diagramCommands().map(({ id, name, icon }) =>
        app.commands.register({
          id,
          name,
          icon,
          check: (checking) => {
            const leafId = focused();
            const s = leafId ? ctx.sessions.get(leafId) : undefined;
            if (!s || !s.loaded()) return false;
            if (!checking) void Promise.resolve(ACTS[id.slice(9)](s, ctx.ui.get(leafId!))).catch((err: Error) => app.ui.notice(err.message, { kind: 'error' }));
            return true;
          },
        }),
      ),
    ];
    return () => {
      for (const f of off) f();
      for (const s of ctx.sessions.values()) s.dispose();
      disposeSpareEngine();
    };
  },
};
