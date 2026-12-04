import { For, Show } from 'solid-js';
import type { App } from '@/core/app';
import { Button, SettingHeading, SettingRow, Toggle } from '@/ui/primitives/controls';
import { Icon } from '@/ui/Icon';
import { canOpenFolder, openFolder, PLUGINS_DIR } from '../shared';
import { pluginManager } from './index';
import { SAMPLE_PLUGINS, sampleFiles } from './samples';

const STATUS_LABEL = { disabled: 'Off', loading: 'Loading', enabled: 'Running', error: 'Failed', review: 'Changed, needs review' } as const;

export default function PluginsTab(props: { app: App }) {
  const app = props.app;
  const m = pluginManager(app)!;
  let input!: HTMLInputElement;
  const fail = (err: unknown) => app.ui.notice((err as Error).message, { kind: 'error' });

  const turnOn = async (on: boolean) => {
    if (on) {
      const ok = await app.ui.confirm({
        title: 'Enable plugins?',
        message: 'Plugins are JavaScript that runs inside Tessera with full access to every note and attachment in this vault, and to the network. A malicious plugin can read, change or delete your files. This choice is stored on this device only, never in the vault, and each plugin must be approved separately. Only enable plugins you wrote or have read.',
        confirmLabel: 'Enable plugins',
        danger: true,
      });
      if (!ok) return;
    }
    await m.setPluginsEnabled(on).catch(fail);
  };

  /** Asks before running files that were not approved on this device, or that changed since. */
  const approveAndEnable = async (id: string) => {
    try {
      const info = await m.needsApproval(id);
      if (info) {
        const ok = await app.ui.confirm({
          title: `Approve and enable ${info.name}?`,
          message: `Version ${info.version}, ${(info.size / 1024).toFixed(1)} KB of code. It will run with full access to this vault. Only approve code you trust.`,
          confirmLabel: 'Approve and enable',
          danger: true,
        });
        if (!ok) return;
      }
      await m.enable(id, info?.hashes);
    } catch (err) {
      fail(err);
    }
  };

  const pickFiles = async () => {
    const files = [...(input.files ?? [])];
    input.value = '';
    if (!files.length) return;
    try {
      const id = await m.install(await Promise.all(files.map(async (f) => ({ name: f.name, text: await f.text() }))));
      app.ui.notice(`Installed ${id}. Turn it on in the list.`);
    } catch (err) {
      fail(err);
    }
  };

  const uninstall = async (id: string, name: string) => {
    if (!(await app.ui.confirm({ title: `Delete ${name}?`, message: `This removes the folder ${PLUGINS_DIR}/${id}, including its saved data.`, confirmLabel: 'Delete', danger: true }))) return;
    await m.uninstall(id).catch(fail);
  };

  return (
    <div class="settings-tab cz-tab">
      <p class="settings-muted cz-intro">
        Tessera plugins use Tessera's own API, documented in <code>docs/PLUGIN_API.md</code>. They are not compatible with Obsidian plugins.
      </p>
      <Show when={!m.pluginsEnabled()}>
        <div class="settings-callout cz-warning" role="note">
          Safe mode is on: no plugin code runs. Plugins have full access to your vault when enabled. Your choice is kept on this device, not in the vault.
        </div>
      </Show>
      <SettingRow name="Enable plugins" description="Allow plugins you have turned on below to run. Off is safe mode.">
        <Toggle value={m.pluginsEnabled()} disabled={!m.canTrust} onChange={(v) => void turnOn(v)} label="Enable plugins" />
      </SettingRow>
      <div class="cz-toolbar">
        <Button icon="refresh-cw" onClick={() => void m.scan()}>Refresh list</Button>
        <Button icon="upload" onClick={() => input.click()}>Install from files</Button>
        <Show when={canOpenFolder(app)}>
          <Button icon="folder-open" onClick={() => void openFolder(app, PLUGINS_DIR)}>Open plugins folder</Button>
        </Show>
        <input ref={input} type="file" multiple hidden accept=".json,.js,application/json,text/javascript" onChange={() => void pickFiles()} data-testid="plugin-file-input" />
      </div>
      <p class="settings-muted cz-hint">Install from files expects manifest.json and main.js selected together.</p>

      <SettingHeading>Installed</SettingHeading>
      <Show
        when={m.records().length}
        fallback={
          <div class="settings-empty" data-search-unit>
            <Icon name="puzzle" size={20} />
            <p>No plugins installed. Install one from files, or add a sample below.</p>
          </div>
        }
      >
        <div class="cz-list" role="list">
          <For each={m.records()}>
            {(r) => (
              <div class="cz-item" role="listitem" data-plugin-id={r.id} data-status={r.status}>
                <SettingRow
                  name={
                    <>
                      {r.manifest?.name ?? r.id}
                      <Show when={r.manifest}>
                        <span class="cz-badge">v{r.manifest!.version}</span>
                      </Show>
                      <span class="cz-badge" classList={{ 'is-error': r.status === 'error', 'is-ok': r.status === 'enabled' }}>{STATUS_LABEL[r.status]}</span>
                    </>
                  }
                  description={
                    <>
                      <Show when={r.manifest}>{[r.manifest!.description, r.manifest!.author && `by ${r.manifest!.author}`].filter(Boolean).join(' · ')}</Show>
                      <Show when={r.error}>
                        <div class="settings-error cz-error">{r.error}</div>
                      </Show>
                    </>
                  }
                >
                  <div class="settings-inline">
                    <Button variant="ghost" icon="refresh-cw" aria-label={`Reload ${r.id}`} disabled={!r.manifest} onClick={() => void m.reload(r.id)} />
                    <Button variant="ghost" icon="trash-2" aria-label={`Delete ${r.id}`} onClick={() => void uninstall(r.id, r.manifest?.name ?? r.id)} />
                    <Show when={r.status === 'review'}>
                      <Button variant="primary" onClick={() => void approveAndEnable(r.id)}>Approve and enable</Button>
                    </Show>
                    <Toggle
                      value={m.isWanted(r.id) && r.status !== 'review'}
                      disabled={!r.manifest}
                      label={`Enable ${r.manifest?.name ?? r.id}`}
                      onChange={(v) => void (v ? approveAndEnable(r.id) : m.disable(r.id))}
                    />
                  </div>
                </SettingRow>
              </div>
            )}
          </For>
        </div>
      </Show>

      <SettingHeading>Sample plugins</SettingHeading>
      <p class="settings-muted cz-hint">Small plugins that show the API. They install into the plugins folder and stay off until you turn them on.</p>
      <div class="cz-list" role="list">
        <For each={SAMPLE_PLUGINS}>
          {(s) => (
            <div class="cz-item" role="listitem" data-sample={s.manifest.id}>
              <SettingRow name={s.manifest.name} description={`${s.manifest.description} Shows: ${s.shows}.`}>
                <Show when={!m.records().some((r) => r.id === s.manifest.id)} fallback={<span class="cz-active">Installed</span>}>
                  <Button variant="primary" onClick={() => void m.install(sampleFiles(s)).catch(fail)}>Install</Button>
                </Show>
              </SettingRow>
            </div>
          )}
        </For>
      </div>
    </div>
  );
}
