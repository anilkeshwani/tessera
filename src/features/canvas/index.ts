import { createComponent } from 'solid-js';
import type { App, Feature } from '@/core/app';
import type { CanvasContext } from './context';
import type { CanvasController } from './controller';
import { createMarkdownLoader } from './markdown';
import { lazyComponent } from '@/ui/lazyComponent';

export { renderCanvasEmbed, type CanvasEmbedOptions } from './embed';

const zoomBy = (c: CanvasController, f: number) => c.zoomAt(c.size.width / 2, c.size.height / 2, f);

/** Canvas key actions; their default keys live in src/core/keybindings/defaults.ts under `canvasFocus`. */
export const CANVAS_KEY_COMMANDS: [string, string, string, (c: CanvasController) => void][] = [
  ['canvas:undo', 'Undo canvas change', 'undo-2', (c) => c.undo()],
  ['canvas:redo', 'Redo canvas change', 'redo-2', (c) => c.redo()],
  ['canvas:select-all', 'Select all canvas cards', 'box-select', (c) => c.select(c.doc().nodes.map((n) => n.id))],
  ['canvas:duplicate', 'Duplicate canvas selection', 'copy', (c) => c.duplicateSelection()],
  ['canvas:group', 'Group canvas selection', 'group', (c) => c.groupSelection()],
  ['canvas:delete', 'Delete canvas selection', 'trash-2', (c) => c.deleteSelection()],
  ['canvas:clear-selection', 'Clear canvas selection', 'x', (c) => c.clearSelection()],
  ['canvas:zoom-to-selection', 'Zoom canvas to selection', 'scan', (c) => c.zoomToSelection()],
  ['canvas:zoom-in', 'Zoom canvas in', 'zoom-in', (c) => zoomBy(c, 1.25)],
  ['canvas:zoom-out', 'Zoom canvas out', 'zoom-out', (c) => zoomBy(c, 0.8)],
];

const NEW_CANVAS = '{\n\t"nodes":[],\n\t"edges":[]\n}';

export const canvasFeature: Feature = {
  id: 'canvas',
  name: 'Canvas',
  description: 'Lay out notes, media and links on an infinite board saved as JSON Canvas.',
  defaultOn: true,
  setup(app: App) {
    const ctx: CanvasContext = { app, controllers: new Map(), loadMarkdown: createMarkdownLoader() };
    const View = lazyComponent(() => import('./CanvasView'));
    const active = () => {
      const leaf = app.workspace.activeLeaf();
      return leaf && leaf.viewState().type === 'canvas' ? ctx.controllers.get(leaf.id) ?? null : null;
    };
    // A key acts on the canvas that has focus, which need not be the active leaf (Tab into a split).
    const focused = () => {
      const host = document.activeElement?.closest<HTMLElement>('.ws-leaf-content');
      const id = host?.dataset.type === 'canvas' ? host.dataset.leaf : undefined;
      return (id && ctx.controllers.get(id)) || active();
    };
    const singleText = () => {
      const c = active();
      if (!c) return null;
      const sel = c.selectedNodes();
      return sel.length === 1 && sel[0].type === 'text' ? { c, id: sel[0].id } : null;
    };

    const off = [
      app.workspace.registerView({
        type: 'canvas',
        extensions: ['canvas'],
        icon: 'layout-dashboard',
        component: (props) => createComponent(View, { app, ctx, leaf: props.leaf }),
      }),
      app.commands.register({
        id: 'canvas:new',
        name: 'Create new canvas',
        icon: 'layout-dashboard',
        run: async () => {
          const folder = app.files.newNoteFolder(app.workspace.activeFile());
          const path = app.vault.availablePath(folder, 'Untitled', 'canvas');
          await app.vault.create(path, NEW_CANVAS);
          await app.workspace.openFile(path);
        },
      }),
      app.commands.register({
        id: 'canvas:convert-to-file',
        name: 'Convert card to file',
        icon: 'file-plus',
        check: (checking) => {
          const t = singleText();
          if (!t) return false;
          if (!checking) void t.c.convertToFile(t.id);
          return true;
        },
      }),
      app.commands.register({
        id: 'canvas:zoom-to-fit',
        name: 'Zoom canvas to fit',
        icon: 'maximize-2',
        check: (checking) => {
          const c = active();
          if (!c) return false;
          if (!checking) c.zoomToFit();
          return true;
        },
      }),
      ...CANVAS_KEY_COMMANDS.map(([id, name, icon, act]) => app.commands.register({
        id,
        name,
        icon,
        check: (checking) => {
          const c = focused();
          if (!c) return false;
          if (!checking) act(c);
          return true;
        },
      })),
    ];
    return () => {
      for (const f of off) f();
      for (const c of ctx.controllers.values()) void c.flush();
    };
  },
};
