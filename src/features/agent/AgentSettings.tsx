import { createSignal, For, onMount, Show, type JSX } from 'solid-js';
import type { App } from '@/core/app';
import { isMarkdown } from '@/core/path';
import { Icon } from '@/ui/Icon';
import { Button, IconButton, Select, SettingHeading, SettingRow, TextInput, Toggle } from '@/ui/primitives/controls';
import { MODE_HELP, MODE_LABEL } from './AgentPane';
import { missingEntries } from './consent';
import type { AgentController } from './controller';
import { InstallLink } from './InstallLink';
import type { AgentHost } from './placement';
import { PLACEMENT_LABEL, PLACEMENTS, type AgentPlacement } from './placementStore';
import { PROVIDER_IDS, PROVIDERS, type ProviderShell } from './providers';
import type { AgentCliInfo, AgentEffort, AgentProvider, PermissionMode } from './types';

/** Claude Code has a switch of its own instead. */
const SHELL_NOTE: Record<ProviderShell, string> = {
  sandboxed: '',
  workspace: " Shell commands you approve can write only inside the vault folder, Grok's own folder and the temporary folders.",
  unsandboxed: ' Shell commands you approve run outside a sandbox.',
};

/** The section of the selected provider has the full reason, so a row only says whether it can be used. */
function Availability(props: { id: AgentProvider; info: AgentCliInfo | undefined }) {
  const missing = () => (props.info?.path ? 'Could not run' : props.id === 'codex-api' ? 'Not set up' : 'Not installed');
  return (
    <span class="ag-mode-help">
      <Show when={props.info} fallback="Looking for it...">
        <Show when={props.info!.found} fallback={missing()}>
          <Icon name="check" size={14} class="ag-found" /> {['Installed', props.info!.version && `version ${props.info!.version}`].filter(Boolean).join(', ')}
        </Show>
      </Show>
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

export function AgentSettings(props: { app: App; controller: AgentController; host: AgentHost }) {
  const c = () => props.controller.consent.consent();
  const update = props.controller.consent.update.bind(props.controller.consent);
  const cli = () => props.controller.cli();
  const [missing, setMissing] = createSignal<readonly string[]>([]);
  const provider = () => PROVIDERS[c().provider];
  onMount(() => {
    if (props.controller.available) props.controller.probeAll();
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
    // Built once: the vault can hold many thousands of paths and the filter runs on every keystroke.
    const all = [...props.app.vault.folders().filter((f) => f.path), ...props.app.vault.files().filter((f) => isMarkdown(f.path))]
      .filter((e) => !have.has(e.path))
      .map((entry) => ({ path: entry.path, isFolder: entry.isFolder, lower: entry.path.toLowerCase() }));
    props.app.ui.suggest<(typeof all)[number]>({
      placeholder: 'Choose a folder or note to exclude',
      items: (q) => {
        const needle = q.toLowerCase();
        const found: typeof all = [];
        for (const e of all) {
          if (!e.lower.includes(needle)) continue;
          if (found.push(e) === 200) break;
        }
        return found;
      },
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
      <SettingRow name="Provider" vertical>
        <div class="ag-modes" role="radiogroup" aria-label="Provider">
          <For each={PROVIDER_IDS}>
            {(id: AgentProvider) => (
              <label class="ag-mode-choice">
                {/* The path is that of the other provider's program, so it does not carry over. */}
                <input type="radio" name="ag-provider" checked={c().provider === id} onChange={() => update({ provider: id, cliPath: '' })} />
                <span>
                  <span class="ag-mode-name">{PROVIDERS[id].name}</span>
                  <Availability id={id} info={props.controller.providerInfo(id)} />
                </span>
              </label>
            )}
          </For>
        </div>
      </SettingRow>
      <Show when={props.controller.providerInfo(c().provider)?.protectsExclusions === false}>
        <Warning>Excluded and locked folders cannot be enforced with this provider, so it does not start while any exist.{SHELL_NOTE[provider().shell]}</Warning>
      </Show>
      <Show when={provider().command === 'codex'}>
        <p class="ag-settings-note">Codex reads files with shell commands, so turn on Allow shell commands to let it read beyond the vault tools.</p>
      </Show>
      <SettingHeading>{provider().name}</SettingHeading>
      <Show when={props.controller.available} fallback={<p class="ag-settings-note">The agent is not available for this vault. It needs a vault folder on this computer.</p>}>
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
        <TextInput value={c().cliPath} placeholder="Found automatically" aria-label={`Path to ${provider().command}`} onChange={(v) => update({ cliPath: v.trim() })} />
        <Button onClick={() => props.controller.recheck()}>Check again</Button>
      </SettingRow>
      <SettingRow name="Model" description="Leave empty for the provider's default. A name belongs to one provider, so change it when you switch. Applies to new conversations.">
        <input
          class="text-input"
          list="ag-models"
          aria-label="Model"
          placeholder="Default"
          spellcheck={false}
          value={props.controller.prefs().model}
          onChange={(e) => {
            props.controller.setPrefs({ model: e.currentTarget.value.trim() });
            e.currentTarget.value = props.controller.prefs().model;
          }}
        />
        <datalist id="ag-models">
          <For each={provider().models}>{(m) => <option value={m} />}</For>
        </datalist>
      </SettingRow>
      <SettingRow name="Effort" description="Applies to new conversations.">
        <Select<AgentEffort | ''>
          aria-label="Effort"
          value={props.controller.prefs().effort}
          options={[{ value: '', label: 'Default' }, { value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }]}
          onChange={(effort) => props.controller.setPrefs({ effort })}
        />
      </SettingRow>

      <SettingHeading>Layout</SettingHeading>
      <SettingRow name="Location" description="Where the agent opens in this vault. Saved on this computer only.">
        <Select<AgentPlacement>
          aria-label="Location"
          value={props.host.placement()}
          options={PLACEMENTS.map((value) => ({ value, label: PLACEMENT_LABEL[value] }))}
          onChange={(placement) => props.host.moveTo(placement)}
        />
      </SettingRow>

      <SettingHeading>Permissions</SettingHeading>
      <p class="ag-settings-note">These choices are saved on this computer only. Nothing in the vault can change them.</p>
      <Show when={!props.controller.consent.available}>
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
        <Toggle value={props.controller.prefs().saveTranscripts} label="Save conversations as notes" onChange={(saveTranscripts) => props.controller.setPrefs({ saveTranscripts })} />
      </SettingRow>
      <SettingRow name="Folder" description="Where conversation notes are saved.">
        <TextInput value={props.controller.prefs().transcriptFolder} aria-label="Folder" onChange={(transcriptFolder) => props.controller.setPrefs({ transcriptFolder })} />
      </SettingRow>
    </div>
  );
}
