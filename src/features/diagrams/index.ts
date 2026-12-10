import { createComponent } from 'solid-js';
import type { App, Feature } from '@/core/app';
import type { DiagramContext, DiagramUiHandle } from './context';
import { DIAGRAM_COMMANDS } from './commandTable';
import { STOCK_ACTIONS } from './stockActions';
import { COMMAND_NAMES } from '../featureText';
import { disposeSpareEngine } from './engine';
import { compareViewDefinition, compareWithFile } from './diff/compare';
import type { DiagramSession } from './session';
import { lazyComponent } from '@/ui/lazyComponent';

/** The XML of a new, empty diagram: one page, stored uncompressed so Git diffs stay readable. */
export const NEW_DIAGRAM =
  '<mxfile host="Tessera">\n  <diagram id="page-1" name="Page 1">\n    <mxGraphModel grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="0" pageScale="1" math="0" shadow="0">\n      <root>\n        <mxCell id="0" />\n        <mxCell id="1" parent="0" />\n      </root>\n    </mxGraphModel>\n  </diagram>\n</mxfile>\n';

type Act = (s: DiagramSession, ui: DiagramUiHandle | undefined) => unknown;

const call = (method: string, ...args: unknown[]): Act => (s) => (s.engine.call as (m: string, ...a: unknown[]) => Promise<unknown>)(method, ...args);
/** Runs a stock action; a disabled one reports why nothing happened instead of failing silently. */
const action = (name: string): Act => async (s) => {
  if (!(await s.engine.call('action', name))) throw new Error(UNAVAILABLE);
};
export const UNAVAILABLE = 'That command does not apply to the current selection.';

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

/** A template's XML as a whole file: a bare `<mxGraphModel>` gets an `<mxfile>` around it. */
export function templateFile(xml: string): string {
  if (/^\s*<mxfile[\s>]/.test(xml)) return xml;
  return `<mxfile host="Tessera">\n  <diagram id="page-1" name="Page 1">${xml.trim()}</diagram>\n</mxfile>\n`;
}

async function saveCopy(s: DiagramSession): Promise<void> {
  const name = s.path.replace(/^.*\//, '').replace(/\.(drawio|dio)(\.(svg|png|xml))?$/i, '');
  const folder = s.path.includes('/') ? s.path.slice(0, s.path.lastIndexOf('/')) : '';
  const value = await s.app.ui.prompt({ title: 'Save a copy as', value: `${name} copy` });
  if (!value?.trim()) return;
  const base = value.trim().replace(/[\\/:*?"<>|#^[\]]/g, '-');
  const path = s.app.vault.availablePath(folder, base, 'drawio');
  await s.app.vault.create(path, await s.engine.call('getXml'));
  s.app.ui.notice(`Saved a copy as ${path}`);
}

async function customZoom(s: DiagramSession): Promise<void> {
  const value = await s.app.ui.prompt({ title: 'Zoom to percent', value: String(Math.round(s.scale() * 100)) });
  const pct = Number(value?.replace('%', '').trim());
  if (!value) return;
  if (!Number.isFinite(pct) || pct < 5 || pct > 1600) throw new Error('Enter a zoom between 5 and 1600 percent.');
  await s.engine.call('zoom', 'set', pct / 100);
}

async function insertImage(s: DiagramSession): Promise<void> {
  const file = await pickFile('image/png,image/jpeg,image/gif,image/webp,image/svg+xml');
  if (!file) return;
  if (file.size > 8 * 1024 * 1024) throw new Error('Choose an image under 8 MB.');
  const url = await new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error('Could not read the image.'));
    r.readAsDataURL(file);
  });
  const size = await new Promise<{ w: number; h: number }>((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ w: img.naturalWidth || 160, h: img.naturalHeight || 120 });
    img.onerror = () => resolve({ w: 160, h: 120 });
    img.src = url;
  });
  const k = Math.min(1, 400 / Math.max(size.w, size.h));
  const w = Math.round(size.w * k);
  const h = Math.round(size.h * k);
  // The style separator is `;`, so the data URL's own `;base64` is escaped the way the engine reads it.
  const style = `shape=image;html=1;verticalLabelPosition=bottom;verticalAlign=top;imageAspect=1;aspect=fixed;image=${url.replace(';base64', ',')};`;
  const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  const xml = `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="2" value="" style="${esc(style)}" vertex="1" parent="1"><mxGeometry width="${w}" height="${h}" as="geometry"/></mxCell></root></mxGraphModel>`;
  await s.engine.call('insert', { id: 'tessera:image', title: file.name, tags: '', width: w, height: h, xml }, null);
}

function pickFile(accept: string): Promise<File | null> {
  return new Promise<File | null>((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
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
}

const view = (key: 'guides' | 'connectionArrows' | 'connectionPoints' | 'tooltips' | 'ruler'): Act => async (s) => {
  const { loadViewSettings, saveViewSettings } = await import('./viewSettings');
  const next = saveViewSettings(s.app, { [key]: !loadViewSettings(s.app)[key] });
  await s.engine.call('setViewSettings', next);
};
const table = (op: string): Act => async (s) => {
  if (!(await s.engine.call('tableOp', op as never))) throw new Error('Select a table cell first.');
};

/** What each diagram command does; ids come from `commandTable.ts` and names from `featureText.ts`. */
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
  'import-foreign': importForeign,
  'insert-mermaid': (s) => import('./ui/ArrangeDialogs').then((m) => m.openInsertMermaid(s)),
  'arrange-layout': (s) => import('./ui/ArrangeDialogs').then((m) => m.openArrangeLayout(s)),
  'route-around': (s) => s.engine.call('route', 'around-shapes'),
  'tidy-connectors': (s) => s.engine.call('route', 'tidy'),
  // The engine's window sits at the frame's right edge, under the style panel.
  'tidy-up': (s, ui) => (ui?.hideInspector(), s.engine.call('tidyUp')),
  'toggle-library': (_s, ui) => ui?.toggleLibrary(),
  find: (_s, ui) => ui?.toggleFind(true),
  'toggle-layers': (_s, ui) => ui?.toggleLayers(),
  'toggle-minimap': (_s, ui) => ui?.toggleMinimap(),
  'toggle-style-panel': (_s, ui) => ui?.toggleInspector(),
  export: (_s, ui) => ui?.openExport(),
  'copy-as-mermaid': (_s, ui) => ui?.openMermaid(),
  'edit-source': action('editDiagram'),
  // File
  'save-now': async (s) => {
    await s.flush();
    s.app.ui.notice('Saved');
  },
  'save-copy': saveCopy,
  'new-from-template': (s) => import('./ui/TemplateChooser').then((m) => m.openTemplateChooser(s, s.app, 'new', (xml, title) => {
    const folder = s.app.files.newNoteFolder(s.path);
    const path = s.app.vault.availablePath(folder, title, 'drawio');
    void s.app.vault.create(path, templateFile(xml)).then(() => s.app.workspace.openFile(path));
  })),
  properties: (s) => import('./ui/PropertiesDialog').then((m) => m.openProperties(s)),
  'export-again': (s) => import('./ui/ExportDialog').then((m) => m.exportAgain(s.app, s)),
  'page-setup': (s) => import('./ui/PageSetupDialog').then((m) => m.openPageSetup(s)),
  print: (_s, ui) => ui?.openPrint(),
  present: (_s, ui) => ui?.present(),
  // Edit
  'copy-as-image': (s) => import('./ui/clipboardExport').then((m) => m.copyAs(s, 'png')),
  'copy-as-svg': (s) => import('./ui/clipboardExport').then((m) => m.copyAs(s, 'svg')),
  'copy-as-text': (s) => import('./ui/clipboardExport').then((m) => m.copyAs(s, 'text')),
  'edit-link': (s) => import('./ui/LinkDialog').then((m) => m.openLinkDialog(s)),
  'edit-data': (s) => import('./ui/EditDataDialog').then((m) => m.openEditData(s)),
  'edit-geometry': (s) => Promise.all([import('./ui/GeometryDialog'), import('./viewSettings')]).then(([m, v]) => m.openGeometry(s, v.loadViewSettings(s.app).units)),
  'edit-tooltip': action('editTooltip'),
  'edit-style': (s) => import('./ui/StyleDialogs').then((m) => m.openEditStyle(s)),
  'edit-connection-points': (s) => import('./ui/StyleDialogs').then((m) => m.openConnectionPoints(s)),
  'toggle-bold': call('toggleFontStyle', 'bold'),
  'toggle-italic': call('toggleFontStyle', 'italic'),
  'toggle-underline': call('toggleFontStyle', 'underline'),
  // View
  'toggle-tags': (_s, ui) => ui?.toggleTags(),
  'toggle-text-panel': (_s, ui) => ui?.toggleTextPanel(),
  'toggle-rail': (_s, ui) => ui?.toggleRail(),
  'toggle-pages': (_s, ui) => ui?.togglePages(),
  'focus-mode': (_s, ui) => ui?.toggleFocus(),
  'toggle-guides': view('guides'),
  'toggle-connection-arrows': view('connectionArrows'),
  'toggle-connection-points': view('connectionPoints'),
  'toggle-tooltips': view('tooltips'),
  'toggle-ruler': view('ruler'),
  'custom-zoom': customZoom,
  'editor-settings': (s) => import('./ui/EditorSettingsDialog').then((m) => m.openEditorSettings(s, (v) => void s.engine.call('setViewSettings', v))),
  'focus-style-panel': (_s, ui) => ui?.focusStylePanel(),
  'shape-search': (_s, ui) => ui?.focusShapeSearch(),
  // Insert and arrange
  'insert-rhombus': (s) => import('./DiagramView').then((m) => s.engine.call('insert', m.BASIC.rhombus, null)),
  'insert-image': insertImage,
  'insert-template': (s) => import('./ui/TemplateChooser').then((m) => m.openTemplateChooser(s, s.app, 'insert', (xml) => void s.engine.call('insertXml', xml))),
  'insert-table': (s, ui) => import('./ui/TablePicker').then((m) => {
    const r = ui?.anchor()?.getBoundingClientRect();
    m.openTablePicker(s, r ? { x: r.left, y: r.bottom } : null, null);
  }),
  'table-insert-row-before': table('insertRowBefore'),
  'table-insert-row-after': table('insertRowAfter'),
  'table-delete-row': table('deleteRow'),
  'table-insert-column-before': table('insertColumnBefore'),
  'table-insert-column-after': table('insertColumnAfter'),
  'table-delete-column': table('deleteColumn'),
  'table-merge-cells': table('merge'),
  'table-unmerge-cells': table('unmerge'),
  'flip-horizontal': call('flip', 'h'),
  'flip-vertical': call('flip', 'v'),
  'parallels-layout': call('parallels'),
  'add-to-scratchpad': (s) => import('./libraries').then(async (m) => {
    if (await m.addToScratchpad(s)) s.app.ui.notice('Added to the scratchpad library');
  }),
  'new-library': (_s, ui) => ui?.toggleLibrary(true),
  'open-library': (_s, ui) => ui?.toggleLibrary(true),
};

/** Command ids with an action, for the test that every listed command does something. */
export const ACT_IDS = Object.keys(ACTS);

export const diagramsFeature: Feature = {
  id: 'diagrams',
  name: 'Diagrams',
  description: 'Draw diagrams in .drawio files.',
  defaultOn: true,
  setup(app: App) {
    const ctx: DiagramContext = { app, sessions: new Map(), ui: new Map() };
    const View = lazyComponent(() => import('./DiagramView'));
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
        name: COMMAND_NAMES['diagrams:new'],
        icon: 'workflow',
        run: async () => {
          const folder = app.files.newNoteFolder(app.workspace.activeFile());
          const path = app.vault.availablePath(folder, 'Untitled diagram', 'drawio');
          await app.vault.create(path, NEW_DIAGRAM);
          await app.workspace.openFile(path);
        },
      }),
      ...DIAGRAM_COMMANDS.map(({ id, icon }) =>
        app.commands.register({
          id,
          name: COMMAND_NAMES[id],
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
