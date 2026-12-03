import { createComponent, lazy } from 'solid-js';
import type { App, Feature } from '@/core/app';
import type { CanvasContext } from './context';
import { createMarkdownLoader } from './markdown';

export { renderCanvasEmbed, type CanvasEmbedOptions } from './embed';

const NEW_CANVAS = '{\n\t"nodes":[],\n\t"edges":[]\n}';

export const canvasFeature: Feature = {
  id: 'canvas',
  name: 'Canvas',
  description: 'Lay out notes, media and links on an infinite board saved as JSON Canvas.',
  defaultOn: true,
  setup(app: App) {
    const ctx: CanvasContext = { app, controllers: new Map(), loadMarkdown: createMarkdownLoader() };
    const View = lazy(() => import('./CanvasView'));
    const active = () => {
      const leaf = app.workspace.activeLeaf();
      return leaf && leaf.viewState().type === 'canvas' ? ctx.controllers.get(leaf.id) ?? null : null;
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
    ];
    return () => {
      for (const f of off) f();
      for (const c of ctx.controllers.values()) void c.flush();
    };
  },
};
