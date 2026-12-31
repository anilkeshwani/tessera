import { createSignal, For, onMount, Show } from 'solid-js';
import type { App } from '@/core/app';
import { isMarkdown } from '@/core/path';
import { openExternalUrl } from '@/core/urls';
import { Icon } from '@/ui/Icon';
import { Button, IconButton, Select, SettingHeading, SettingRow, TextInput, Toggle } from '@/ui/primitives/controls';
import { MODE_LABEL } from './AgentPane';
import { missingEntries } from './consent';
import type { AgentController } from './controller';
import type { AgentEffort, PermissionMode } from './types';

const DOWNLOAD_URL = 'https://claude.com/claude-code';
const MODELS = ['fable', 'opus', 'sonnet', 'haiku'];
const MODE_HELP: Record<PermissionMode, string> = {
  ask: 'Every write and every command asks first.',
  'accept-edits': 'Edits to files inside the vault are allowed. Commands and anything else ask.',
  'read-only': 'Writes and commands are refused without asking.',
};

export function AgentSettings(props: { app: App; controller: AgentController }) {
  const c = () => props.controller.consent.consent();
  const update = props.controller.consent.update.bind(props.controller.consent);
  const cli = () => props.controller.cli();
  const [missing, setMissing] = createSignal<readonly string[]>([]);
  onMount(() => void missingEntries(props.app, c().exclude).then(setMissing));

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
      <SettingHeading>Claude Code</SettingHeading>
      <Show when={props.controller.available} fallback={<p class="ag-settings-note">The agent is not available for this vault. It needs a vault folder on this computer.</p>}>
        <p class="ag-settings-note" role="status">
          <Show when={cli()} fallback="Looking for Claude Code...">
            {(info) => (
              <Show
                when={info().found}
                fallback={
                  <>
                    {info().error ?? 'Claude Code was not found.'}{' '}
                    <a class="external-link" href={DOWNLOAD_URL} onClick={(e) => { e.preventDefault(); openExternalUrl(DOWNLOAD_URL); }}>{DOWNLOAD_URL}</a>
                  </>
                }
              >
                Found {info().version} at <code>{info().path}</code>
              </Show>
            )}
          </Show>
        </p>
        <Show when={cli() && !cli()!.git}>
          <p class="ag-settings-note">Git was not found, so changes cannot be reviewed or restored.</p>
        </Show>
      </Show>
      <SettingRow name="Path to claude">
        <TextInput value={c().cliPath} placeholder="Found automatically" aria-label="Path to claude" onChange={(v) => update({ cliPath: v.trim() })} />
        <Button onClick={() => props.controller.recheck()}>Check again</Button>
      </SettingRow>
      <SettingRow name="Model" description="Leave empty for the CLI's default. Applies to new conversations.">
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
          <For each={MODELS}>{(m) => <option value={m} />}</For>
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
                  {MODE_LABEL[mode]}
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
      <Show when={c().allowShell}>
        <SettingRow name="Sandbox shell commands" description="Confine commands to the vault folder.">
          <Toggle value={c().sandboxShell} label="Sandbox shell commands" onChange={(sandboxShell) => update({ sandboxShell })} />
        </SettingRow>
        <Show when={c().sandboxShell && cli()?.sandbox === false}>
          <p class="ag-settings-warning" role="alert">This computer has no sandbox (Linux needs bubblewrap and socat). The agent will not start with shell commands allowed until you install them or turn this off.</p>
        </Show>
        <Show when={!c().sandboxShell}>
          <p class="ag-settings-warning">Shell commands can read excluded folders and write outside the vault.</p>
        </Show>
      </Show>
      <SettingRow name="Allow web search and fetch">
        <Toggle value={c().allowWeb} label="Allow web search and fetch" onChange={(allowWeb) => update({ allowWeb })} />
      </SettingRow>
      <SettingRow name="Excluded folders and notes" description="The agent cannot read, search or change these. Locked (encrypted) folders are always excluded." vertical>
        <ul class="ag-excluded">
          <For each={c().exclude}>
            {(path) => (
              <li>
                <span>
                  {path}
                  <Show when={missing().includes(path)}>
                    {' '}
                    <span class="ag-excluded-missing">missing</span>
                  </Show>
                </span>
                <IconButton icon="x" label={`Remove ${path}`} onClick={() => update(({ exclude }) => ({ exclude: exclude.filter((p) => p !== path) }))} />
              </li>
            )}
          </For>
        </ul>
        <Button icon="plus" onClick={addExclusion}>Add</Button>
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
