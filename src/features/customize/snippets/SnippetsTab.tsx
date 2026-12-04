import { For, Show } from 'solid-js';
import type { App } from '@/core/app';
import { Button, SettingRow, Toggle } from '@/ui/primitives/controls';
import { Icon } from '@/ui/Icon';
import { canOpenFolder, openFolder, SNIPPETS_DIR } from '../shared';
import { snippetController } from './controller';

export default function SnippetsTab(props: { app: App }) {
  const c = snippetController(props.app)!;
  const missing = () => c.enabled().filter((k) => !c.snippets().some((s) => s.key === k));
  const create = async () => {
    const name = await props.app.ui.prompt({ title: 'New CSS snippet', placeholder: 'my-snippet', confirmLabel: 'Create' });
    if (!name?.trim()) return;
    try {
      const key = await c.create(name);
      props.app.ui.notice(`Created ${SNIPPETS_DIR}/${key}.css`);
    } catch (err) {
      props.app.ui.notice((err as Error).message, { kind: 'error' });
    }
  };
  return (
    <div class="settings-tab cz-tab">
      <p class="settings-muted cz-intro">
        Snippets are <code>.css</code> files in <code>{SNIPPETS_DIR}</code>. Enabled snippets load after the theme, in alphabetical order. Snippets from the Obsidian config folder are read-only.
      </p>
      <div class="cz-toolbar">
        <Button icon="plus" onClick={() => void create()}>New snippet</Button>
        <Button icon="refresh-cw" onClick={() => void c.reload().then(() => props.app.ui.notice('Snippets reloaded'))}>Reload snippets</Button>
        <Show when={canOpenFolder(props.app)}>
          <Button icon="folder-open" onClick={() => void openFolder(props.app, SNIPPETS_DIR)}>Open snippets folder</Button>
        </Show>
      </div>
      <Show when={c.snippets().length || missing().length} fallback={
          <div class="settings-empty" data-search-unit>
            <Icon name="code" size={20} />
            <p>No snippets yet. Create one to restyle the app with your own CSS.</p>
          </div>
        }>
        <div class="cz-list" role="list">
          <For each={c.snippets()}>
            {(s) => (
              <div class="cz-item" role="listitem" data-snippet-key={s.key}>
                <SettingRow
                  name={
                    <>
                      {s.name}
                      <Show when={s.source === 'obsidian'}>
                        <span class="cz-badge">From Obsidian config</span>
                      </Show>
                    </>
                  }
                  description={s.path}
                >
                  <Toggle value={c.enabled().includes(s.key)} onChange={(v) => c.setEnabled(s.key, v)} label={`Enable ${s.name}`} />
                </SettingRow>
              </div>
            )}
          </For>
          <For each={missing()}>
            {(k) => (
              <div class="cz-item" role="listitem">
                <SettingRow name={k} description="Enabled, but the file was not found.">
                  <Button variant="ghost" onClick={() => c.setEnabled(k, false)}>Forget</Button>
                </SettingRow>
              </div>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}
