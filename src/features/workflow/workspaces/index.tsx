import { createSignal, For, Show } from 'solid-js';
import type { App, Feature } from '@/core/app';
import { Button, IconButton } from '@/ui/primitives/controls';
import { SuggestRow } from '@/features/core/suggestRows';
import { fuzzy } from '@/ui/primitives/fuzzy';

async function saveLayoutAs(app: App, initial = ''): Promise<void> {
  const name = (await app.ui.prompt({ title: 'Save workspace layout', value: initial, placeholder: 'Layout name', confirmLabel: 'Save' }))?.trim();
  if (!name) return;
  if (app.workspace.layoutNames().includes(name)) {
    const ok = await app.ui.confirm({ title: `Replace "${name}"?`, message: 'A layout with this name exists. It is overwritten with the current layout.', confirmLabel: 'Replace', danger: true });
    if (!ok) return;
  }
  app.workspace.saveLayout(name);
  app.ui.notice(`Saved workspace "${name}".`);
}

function loadLayoutPicker(app: App): void {
  const names = app.workspace.layoutNames();
  if (!names.length) {
    app.ui.notice('No saved workspaces yet. Use "Workspaces: Save workspace layout" first.');
    return;
  }
  app.ui.suggest<string>({
    placeholder: 'Load a workspace layout',
    items: (q) => {
      const query = q.trim();
      if (!query) return names;
      return names
        .map((n) => ({ n, m: fuzzy(query, n) }))
        .filter((x) => x.m)
        .sort((a, b) => b.m!.score - a.m!.score)
        .map((x) => x.n);
    },
    render: (n, q) => <SuggestRow icon="layout-dashboard" title={n} ranges={q ? fuzzy(q, n)?.ranges : undefined} />,
    onChoose: (n) => {
      app.workspace.loadLayout(n);
      app.ui.notice(`Loaded workspace "${n}".`);
    },
    instructions: [{ key: '↵', label: 'load' }, { key: 'esc', label: 'cancel' }],
  });
}

function ManageLayouts(props: { app: App; close: () => void }) {
  const app = props.app;
  const [names, setNames] = createSignal(app.workspace.layoutNames());
  const refresh = () => setNames(app.workspace.layoutNames());
  const rename = async (name: string) => {
    const next = (await app.ui.prompt({ title: `Rename "${name}"`, value: name, confirmLabel: 'Rename' }))?.trim();
    if (!next || next === name) return;
    if (names().includes(next)) {
      app.ui.notice(`A layout named "${next}" already exists.`, { kind: 'error' });
      return;
    }
    // Layouts are only addressable by name, so copy one by loading it. The open layout is
    // parked under a temporary name and put back afterwards.
    if (!app.workspace.layoutNames().includes(name)) return;
    const park = `.rename-${Date.now()}`;
    app.workspace.saveLayout(park);
    try {
      app.workspace.loadLayout(name);
      app.workspace.saveLayout(next);
      app.workspace.deleteLayout(name);
    } finally {
      app.workspace.loadLayout(park);
      app.workspace.deleteLayout(park);
    }
    refresh();
  };
  return (
    <div class="wf-layouts">
      <Show when={names().length} fallback={<div class="wf-empty">No saved layouts.</div>}>
        <For each={names()}>
          {(n) => (
            <div class="wf-layout-row">
              <span class="wf-layout-name">{n}</span>
              <Button onClick={() => { app.workspace.loadLayout(n); props.close(); }}>Load</Button>
              <IconButton icon="pencil" label={`Rename ${n}`} onClick={() => void rename(n)} />
              <IconButton
                icon="trash-2"
                label={`Delete ${n}`}
                onClick={async () => {
                  if (await app.ui.confirm({ title: `Delete "${n}"?`, confirmLabel: 'Delete', danger: true })) {
                    app.workspace.deleteLayout(n);
                    refresh();
                  }
                }}
              />
            </div>
          )}
        </For>
      </Show>
      <div class="dialog-actions">
        <Button onClick={() => void saveLayoutAs(app).then(refresh)}>Save current layout</Button>
        <Button variant="primary" onClick={props.close}>Done</Button>
      </div>
    </div>
  );
}

export const workspacesFeature: Feature = {
  id: 'workspaces',
  name: 'Workspaces',
  description: 'Saves the arrangement of tabs and panes under a name and loads it later.',
  defaultOn: false,
  setup(app) {
    const manage = () => void app.ui.modal({ title: 'Manage workspace layouts', class: 'modal-dialog', content: (close) => <ManageLayouts app={app} close={close} /> });
    const offs = [
      app.commands.register({ id: 'workspaces:save', name: 'Workspaces: Save workspace layout', icon: 'save', run: () => saveLayoutAs(app) }),
      app.commands.register({ id: 'workspaces:load', name: 'Workspaces: Load workspace layout', icon: 'layout-dashboard', run: () => loadLayoutPicker(app) }),
      app.commands.register({ id: 'workspaces:manage', name: 'Workspaces: Manage workspace layouts', icon: 'layout-list', run: manage }),
      app.workspace.registerRibbonAction({ id: 'workspaces:load', title: 'Manage workspace layouts', icon: 'layout-dashboard', order: 70, onClick: manage }),
    ];
    return () => offs.forEach((o) => o());
  },
};
