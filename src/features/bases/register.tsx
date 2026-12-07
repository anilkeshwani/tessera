import type { App } from '@/core/app';
import { dirname } from '@/core/path';
import { BaseView } from './BaseView';
import { MAX_ORDER_PATHS } from './boardOrder';
import { newBaseText } from './engine';
import { registerBaseCodeBlock } from './codeblock';

export const INSERT_TEMPLATE = '```base\nfilters:\n  and:\n    - file.hasTag("tag")\nviews:\n  - type: table\n    name: Table\n    order:\n      - file.name\n```\n';

/** Registers the "base" view, commands and the ```base block processor. Returns a teardown function. */
export function setupBases(app: App, opts: { codeBlock?: boolean } = {}): () => void {
  const offs: (() => void)[] = [];
  const renamed = new Map<string, string>();
  const resolveBoardPath = (path: string): string | null => {
    const seen = new Set<string>();
    while (!app.vault.get(path)) {
      const next = renamed.get(path);
      if (!next || seen.has(path)) return null;
      seen.add(path);
      path = next;
    }
    return path;
  };
  offs.push(app.vault.on('rename', (entry, before) => {
    if (entry.isFolder) return;
    renamed.set(before, entry.path);
    if (renamed.size > MAX_ORDER_PATHS) renamed.delete(renamed.keys().next().value!);
  }));
  offs.push(
    app.workspace.registerView({
      type: 'base',
      extensions: ['base'],
      icon: 'table-2',
      component: (props) => <BaseView leaf={props.leaf} app={app} resolveBoardPath={resolveBoardPath} />,
    }),
  );

  offs.push(
    app.commands.register({
      id: 'bases:new',
      name: 'Databases: Create new database',
      icon: 'table-2',
      run: async () => {
        const active = app.workspace.activeFile();
        const folder = active ? dirname(active) : app.files.newNoteFolder(null);
        const path = app.vault.availablePath(folder, 'Untitled database', 'base');
        try {
          await app.vault.create(path, newBaseText());
          await app.workspace.openFile(path);
        } catch (e) {
          app.ui.notice(`Could not create the database: ${(e as Error).message}`, { kind: 'error' });
        }
      },
    }),
  );

  offs.push(
    app.commands.register({
      id: 'bases:insert',
      name: 'Databases: Insert database into note',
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

  // The lazy feature registers the block processor eagerly, so it can skip it here.
  if (opts.codeBlock !== false) offs.push(registerBaseCodeBlock(app));

  return () => {
    for (const off of offs.splice(0)) off();
  };
}
