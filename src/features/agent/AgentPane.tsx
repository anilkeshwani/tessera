import { For, onMount, Show } from 'solid-js';
import type { App } from '@/core/app';
import { Button, IconButton } from '@/ui/primitives/controls';
import { Composer } from './Composer';
import type { AgentController } from './controller';
import { relativeDate, showHistory } from './history';
import { InstallLink } from './InstallLink';
import type { AgentHost } from './placement';
import type { AgentPlacement } from './placementStore';
import { PROVIDERS } from './providers';
import { StatusRow } from './StatusRow';
import { Transcript } from './Transcript';

export const EXAMPLE_PROMPTS = [
  'Summarize the note I have open',
  'Which notes link to this one, and what do they say about it?',
  'Find notes about … and list open questions',
];

function Header(props: { app: App; host: AgentHost; agent: AgentController }) {
  const title = () => props.agent.session()?.title() || 'New conversation';
  const more = (e: MouseEvent) => {
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
    props.app.ui.menu(props.host.menu(props.agent), { x: box.left, y: box.bottom });
  };
  return (
    <div class="ps-toolbar ag-header">
      <span class="ps-toolbar-title" title={title()}>{title()}</span>
      <span class="ag-header-provider">{PROVIDERS[props.agent.provider()].name}</span>
      <IconButton icon="history" label="History" onClick={() => void showHistory(props.app, props.host, props.agent)} />
      <IconButton icon="square-pen" label="New conversation" onClick={() => void props.agent.newConversation()} />
      <IconButton icon="more-horizontal" label="More" aria-haspopup="menu" onClick={more} />
    </div>
  );
}

/** Shown instead of a conversation when the provider's program cannot be used. */
function NotFound(props: { app: App; agent: AgentController }) {
  const { probes } = props.agent.hub;
  const provider = () => PROVIDERS[props.agent.provider()];
  const info = () => probes.info(props.agent.provider());
  return (
    <div class="ag-setup">
      <p class="ag-setup-title">{info()?.path ? `${provider().name} could not run` : `${provider().name} was not found`}</p>
      <p class="ag-setup-error">{info()?.error ?? info()?.path}</p>
      <p class="ag-setup-error">{provider().install} <InstallLink url={provider().url} /></p>
      <div class="ag-setup-buttons">
        <Button variant="primary" onClick={() => probes.recheck(props.agent.provider())}>Check again</Button>
        <Button onClick={() => props.app.ui.openSettings('agent')}>Open settings</Button>
      </div>
    </div>
  );
}

function Welcome(props: { host: AgentHost; agent: AgentController }) {
  const entries = () => props.host.hub.conversations.entries();
  const use = (prompt: string) => {
    props.agent.setDraft(prompt);
    props.agent.focusComposer();
  };
  return (
    <div class="ag-setup">
      <p class="ag-setup-title">Ask {PROVIDERS[props.agent.provider()].name} about your notes</p>
      <For each={EXAMPLE_PROMPTS}>{(prompt) => <button type="button" class="ag-example" onClick={() => use(prompt)}>{prompt}</button>}</For>
      <Show when={entries().length}>
        <p class="ag-setup-title ag-recent-title">Recent conversations</p>
        <For each={entries().slice(0, 5)}>
          {(entry) => (
            <button type="button" class="ag-recent ag-recent-row" onClick={() => props.host.openConversation(entry.id, props.agent)}>
              <span class="ag-recent-name">{entry.title}</span>
              <span class="ag-recent-date">{relativeDate(entry.updatedAt)}</span>
            </button>
          )}
        </For>
      </Show>
    </div>
  );
}

/** The surface of one agent. In a tab, the tab's own header has the title and the actions. */
export function AgentPane(props: { app: App; host: AgentHost; agent: AgentController; placement: AgentPlacement }) {
  const { hub } = props.host;
  const session = () => props.agent.session();
  /** Not while a turn runs: it keeps its own process, and its transcript can hold an open approval. */
  const notFound = () => (session()?.status() ?? 'idle') === 'idle' && hub.probes.info(props.agent.provider())?.found === false;
  const noteConversation = () => {
    const entry = hub.noteConversation();
    return entry && !props.agent.has(entry.id) ? entry : null;
  };
  const asked = () => props.agent.approvals().at(-1);
  onMount(() => {
    if (hub.available) hub.probes.findMissing();
  });

  return (
    <div class="ag" data-placement={props.placement} onFocusIn={() => props.host.use(props.agent)}>
      <Show when={hub.available} fallback={<div class="ps-note">The agent is not available for this vault. It needs a vault folder on this computer.</div>}>
        <Show when={props.placement !== 'tab'}>
          <Header app={props.app} host={props.host} agent={props.agent} />
        </Show>
        <Show when={noteConversation()}>
          {(entry) => (
            <div class="ag-continue">
              <Button onClick={() => props.host.openConversation(entry().id, props.agent)}>Continue this conversation</Button>
            </div>
          )}
        </Show>
        <Show when={!notFound()} fallback={<NotFound app={props.app} agent={props.agent} />}>
          <Show when={session()} keyed fallback={<Welcome host={props.host} agent={props.agent} />}>
            {(s) => <Transcript app={props.app} agent={props.agent} session={s} />}
          </Show>
        </Show>
        <div class="ag-sr" aria-live="polite">{asked() ? `The agent asks: ${asked()}` : ''}</div>
        <StatusRow app={props.app} agent={props.agent} />
        <Composer app={props.app} agent={props.agent} />
      </Show>
    </div>
  );
}
