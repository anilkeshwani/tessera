import { createSignal, For, onMount, Show, type JSX } from 'solid-js';
import type { App } from '@/core/app';
import { isMarkdown } from '@/core/path';
import type { VaultEntry } from '@/core/vault';
import { Icon } from '@/ui/Icon';
import { Button, IconButton, Select, SettingHeading, SettingRow, TextInput, Toggle } from '@/ui/primitives/controls';
import { missingEntries } from './consent';
import { InstallLink } from './InstallLink';
import { createPathFilter } from './pathFilter';
import type { AgentHost } from './placement';
import { SIDE_LABEL, SIDES, type AgentSide } from './placementStore';
import { PROVIDER_IDS, PROVIDERS } from './providers';
import { availability, factsOf, MODE_HELP, MODE_LABEL } from './StatusRow';
import type { AgentCliInfo, AgentEffort, AgentProvider, PermissionMode } from './types';

/** The section of the selected provider has the full reason, so a row only says whether it can be used. */
function Availability(props: { id: AgentProvider; info: AgentCliInfo | undefined }) {
  return (
    <span class="ag-mode-help">
      <Show when={props.info?.found}>
        <Icon name="check" size={14} class="ag-found" />{' '}
      </Show>
      {[availability(props.id, props.info), props.info?.found && props.info.version && `version ${props.info.version}`].filter(Boolean).join(', ')}
    </span>
  );
}

function Warning(props: { alert?: boolean; children: JSX.Element }) {
  return (
    <p class="ag-warning" role={props.alert ? 'alert' : undefined}>
      <Icon name="triangle-alert" size={16} />
      <span>{props.children}</span>
    </p>
  );
}

export function AgentSettings(props: { app: App; host: AgentHost }) {
  const { hub } = props.host;
  const { probes } = hub;
  const c = () => hub.consent.consent();
  const update = hub.consent.update.bind(hub.consent);
  const cli = () => probes.info(c().provider);
  const [missing, setMissing] = createSignal<readonly string[]>([]);
  const provider = () => PROVIDERS[c().provider];
  const model = () => hub.prefs().models[c().provider] ?? '';
  onMount(() => {
    if (hub.available) PROVIDER_IDS.forEach(probes.recheck);
  });
  onMount(() => void missingEntries(props.app, c().exclude).then(setMissing));

  let excludedList!: HTMLUListElement;
  let addButton!: HTMLButtonElement;
  /** Focus moves on, because the dialog hears no Escape once it is lost with the removed button. */
  const removeExclusion = (path: string, index: number) => {
    update(({ exclude }) => ({ exclude: exclude.filter((p) => p !== path) }));
    const left = excludedList.querySelectorAll('button');
    (left[Math.min(index, left.length - 1)] ?? addButton).focus();
  };

  const addExclusion = () => {
    const have = new Set(c().exclude);
    const entries = [...props.app.vault.folders().filter((f) => f.path), ...props.app.vault.files().filter((f) => isMarkdown(f.path))].filter((e) => !have.has(e.path));
    props.app.ui.suggest<VaultEntry>({
      placeholder: 'Choose a folder or note to exclude',
      items: createPathFilter(entries),
      render: (e) => (
        <span class="ag-suggest">
          <Icon name={e.isFolder ? 'folder' : 'file-text'} size={14} /> {e.path}
        </span>
      ),
      onChoose: (e) => update(({ exclude }) => ({ exclude: [...new Set([...exclude, e.path])] })),
    });
  };

  return (
    <div class="ag-settings">
      <SettingRow name="Default provider" description="New conversations start with it. The menu below a conversation changes its provider." vertical>
        <div class="ag-modes" role="radiogroup" aria-label="Default provider">
          <For each={PROVIDER_IDS}>
            {(id: AgentProvider) => (
              <label class="ag-mode-choice">
                <input type="radio" name="ag-provider" checked={c().provider === id} onChange={() => hub.chooseDefaultProvider(id)} />
                <span>
                  <span class="ag-mode-name">{PROVIDERS[id].name}</span>
                  <Availability id={id} info={probes.info(id)} />
                </span>
              </label>
            )}
          </For>
        </div>
      </SettingRow>
      <ul class="ag-facts" aria-label={`About ${provider().name}`}>
        <For each={factsOf(hub, c().provider)}>
          {(fact) => (
            <li classList={{ 'is-warning': fact.warn }}>
              <Icon name={fact.icon} size={14} />
              <span>{fact.text}</span>
            </li>
          )}
        </For>
      </ul>
      <SettingHeading>{provider().name}</SettingHeading>
      <Show when={hub.available} fallback={<p class="ag-settings-note">The agent is not available for this vault. It needs a vault folder on this computer.</p>}>
        <p class="ag-settings-note" role="status">
          <Show when={cli()} fallback={`Looking for ${provider().name}...`}>
            {(info) => (
              <Show
                when={info().found}
                fallback={
                  <>
                    {info().error ?? `${provider().name} was not found.`} {provider().install} <InstallLink url={provider().url} />
                  </>
                }
              >
                Found {info().version} at <code>{info().path}</code>
              </Show>
            )}
          </Show>
        </p>
        <Show when={cli() && !cli()!.git}>
          <p class="ag-settings-note">Git was not found, so changes cannot be reviewed or reverted.</p>
        </Show>
      </Show>
      <SettingRow name={`Path to ${provider().command}`}>
        <TextInput value={c().cliPaths[c().provider] ?? ''} placeholder="Found automatically" aria-label={`Path to ${provider().command}`} onChange={(v) => update(({ provider: id, cliPaths }) => ({ cliPaths: { ...cliPaths, [id]: v.trim() } }))} />
        <Button onClick={() => probes.recheck(c().provider)}>Check again</Button>
      </SettingRow>
      <SettingRow name="Model" description="Leave empty for the provider's default. Each provider keeps its own. Applies to new conversations.">
        <input
          class="text-input"
          list="ag-models"
          aria-label="Model"
          placeholder="Default"
          spellcheck={false}
          value={model()}
          onChange={(e) => {
            hub.setPrefs({ models: { ...hub.prefs().models, [c().provider]: e.currentTarget.value.trim() } });
            e.currentTarget.value = model();
          }}
        />
        <datalist id="ag-models">
          <For each={provider().models}>{(m) => <option value={m} />}</For>
        </datalist>
      </SettingRow>
      <SettingRow name="Effort" description="Applies to new conversations.">
        <Select<AgentEffort | ''>
          aria-label="Effort"
          value={hub.prefs().effort}
          options={[{ value: '', label: 'Default' }, { value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }]}
          onChange={(effort) => hub.setPrefs({ effort })}
        />
      </SettingRow>

      <SettingHeading>Layout</SettingHeading>
      <SettingRow name="Location" description="The sidebar the agent opens in. Any agent can also move to a tab. Saved on this computer only.">
        <Select<AgentSide> aria-label="Location" value={props.host.side()} options={SIDES.map((value) => ({ value, label: SIDE_LABEL[value] }))} onChange={props.host.setSide} />
      </SettingRow>

      <SettingHeading>Permissions</SettingHeading>
      <p class="ag-settings-note">These choices are saved on this computer only. Nothing in the vault can change them.</p>
      <Show when={!hub.consent.available}>
        <p class="ag-settings-note">This computer has no storage for these choices, so the defaults apply and nothing is saved.</p>
      </Show>
      <SettingRow name="Permission mode" vertical>
        <div class="ag-modes" role="radiogroup" aria-label="Permission mode">
          <For each={Object.keys(MODE_LABEL) as PermissionMode[]}>
            {(mode) => (
              <label class="ag-mode-choice">
                <input type="radio" name="ag-mode" checked={c().mode === mode} onChange={() => update({ mode })} />
                <span>
                  <span class="ag-mode-name">{MODE_LABEL[mode]}</span>
                  <span class="ag-mode-help">{MODE_HELP[mode]}</span>
                </span>
              </label>
            )}
          </For>
        </div>
      </SettingRow>
      <SettingRow name="Allow shell commands" description="The agent can then run commands in the vault folder, and each command asks first.">
        <Toggle value={c().allowShell} label="Allow shell commands" onChange={(allowShell) => update({ allowShell })} />
      </SettingRow>
      <Show when={c().allowShell && c().provider === 'claude'}>
        <SettingRow name="Sandbox shell commands" description="Confine commands to the vault folder.">
          <Toggle value={c().sandboxShell} label="Sandbox shell commands" onChange={(sandboxShell) => update({ sandboxShell })} />
        </SettingRow>
        <Show when={c().sandboxShell && cli()?.sandbox === false}>
          <Warning alert>This computer has no sandbox (Linux needs bubblewrap and socat). The agent will not start with shell commands allowed until you install them or turn this off.</Warning>
        </Show>
        <Show when={!c().sandboxShell}>
          <Warning>Shell commands can read excluded folders and write outside the vault.</Warning>
        </Show>
      </Show>
      <SettingRow name="Allow web search and fetch" description="The agent can search the web and open pages.">
        <Toggle value={c().allowWeb} label="Allow web search and fetch" onChange={(allowWeb) => update({ allowWeb })} />
      </SettingRow>
      <SettingRow name="Excluded folders and notes" description="The agent cannot read, search or change these. Locked (encrypted) folders are always excluded." vertical>
        <ul ref={excludedList} class="ag-excluded">
          <For each={c().exclude}>
            {(path, i) => (
              <li>
                <span>
                  {path}
                  <Show when={missing().includes(path)}>
                    {' '}
                    <span class="ag-excluded-missing">missing</span>
                  </Show>
                </span>
                <IconButton icon="x" label={`Remove ${path}`} onClick={() => removeExclusion(path, i())} />
              </li>
            )}
          </For>
        </ul>
        <Button ref={addButton} icon="plus" onClick={addExclusion}>Add</Button>
      </SettingRow>

      <SettingHeading>Conversations</SettingHeading>
      <SettingRow name="Save conversations as notes">
        <Toggle value={hub.prefs().saveTranscripts} label="Save conversations as notes" onChange={(saveTranscripts) => hub.setPrefs({ saveTranscripts })} />
      </SettingRow>
      <SettingRow name="Folder" description="Where conversation notes are saved.">
        <TextInput value={hub.prefs().transcriptFolder} aria-label="Folder" onChange={(transcriptFolder) => hub.setPrefs({ transcriptFolder })} />
      </SettingRow>
    </div>
  );
}
