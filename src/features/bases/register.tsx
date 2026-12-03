import type { App } from '@/core/app';
import { dirname } from '@/core/path';
import { BaseView } from './BaseView';
import { newBaseText } from './engine';
import { renderBaseEmbed } from './embed';

export const INSERT_TEMPLATE = '```base\nfilters:\n  and:\n    - file.hasTag("tag")\nviews:\n  - type: table\n    name: Table\n    order:\n      - file.name\n```\n';

type CodeBlockModule = {
  registerCodeBlockProcessor?: (lang: string, fn: (source: string, el: HTMLElement, ctx: { app: App; sourcePath: string; addCleanup(fn: () => void): void }) => void) => () => void;
};

// Globs resolve at build time and yield nothing when the module is absent, so a missing editor
// export skips the registration instead of breaking the build.
const editorModules = import.meta.glob('/src/editor/index.ts');
const registryModules = import.meta.glob('/src/editor/render/registry.ts');

async function registerCodeBlock(app: App): Promise<(() => void) | null> {
  for (const loader of [...Object.values(editorModules), ...Object.values(registryModules)]) {
    try {
      const mod = (await loader()) as CodeBlockModule;
      if (typeof mod.registerCodeBlockProcessor === 'function') {
        return mod.registerCodeBlockProcessor('base', (source, el, ctx) => {
          el.classList.add('bs-codeblock');
          ctx.addCleanup(renderBaseEmbed(ctx.app ?? app, el, { source, sourcePath: ctx.sourcePath }));
        });
      }
    } catch (e) {
      console.warn('bases: could not load the editor module', e);
    }
  }
  return null;
}

/** Registers the "base" view, commands and the ```base block processor. Returns a teardown function. */
export function setupBases(app: App): () => void {
  const offs: (() => void)[] = [];
  offs.push(
    app.workspace.registerView({
      type: 'base',
      extensions: ['base'],
      icon: 'table-2',
      component: (props) => <BaseView leaf={props.leaf} app={app} />,
    }),
  );

  offs.push(
    app.commands.register({
      id: 'bases:new',
      name: 'Bases: Create new base',
      icon: 'table-2',
      run: async () => {
        const active = app.workspace.activeFile();
        const folder = active ? dirname(active) : app.files.newNoteFolder(null);
        const path = app.vault.availablePath(folder, 'Untitled', 'base');
        try {
          await app.vault.create(path, newBaseText());
          await app.workspace.openFile(path);
        } catch (e) {
          app.ui.notice(`Could not create the base: ${(e as Error).message}`, { kind: 'error' });
        }
      },
    }),
  );

  offs.push(
    app.commands.register({
      id: 'bases:insert',
      name: 'Bases: Insert new base',
      icon: 'table-2',
      check(checking) {
        const ed = app.workspace.activeEditor();
        if (checking) return ed !== null;
        if (!ed) return;
        const cur = ed.getCursor('from');
        const atLineStart = cur.ch === 0;
        ed.replaceSelection((atLineStart ? '' : '\n') + INSERT_TEMPLATE);
        ed.focus();
      },
    }),
  );

  let disposed = false;
  void registerCodeBlock(app).then((off) => {
    if (!off) return;
    if (disposed) off();
    else offs.push(off);
  });

  return () => {
    disposed = true;
    for (const off of offs.splice(0)) off();
  };
}
