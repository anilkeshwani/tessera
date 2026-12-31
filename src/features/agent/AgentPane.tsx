import { createMemo, For, Show } from 'solid-js';
import type { App } from '@/core/app';
import { Icon } from '@/ui/Icon';
import { Button, IconButton } from '@/ui/primitives/controls';
import { Composer } from './Composer';
import type { AgentController } from './controller';
import { relativeDate, showHistory } from './history';
import { InstallLink } from './InstallLink';
import { PROVIDERS } from './providers';
import { Transcript } from './Transcript';
import type { AgentPlacement } from './placementStore';
import type { PermissionMode } from './types';

export const MODE_LABEL: Record<PermissionMode, string> = { ask: 'Ask before changes', 'accept-edits': 'Edit without asking', 'read-only': 'Read only' };

export const MODE_HELP: Record<PermissionMode, string> = {
  ask: 'Every write and every command asks first.',
  'accept-edits': 'Edits to files inside the vault are allowed. Commands and anything else ask.',
  'read-only': 'Writes and commands are refused without asking.',
};

export const EXAMPLE_PROMPTS = [
  'Summarize the note I have open',
  'Which notes link to this one, and what do they say about it?',
  'Find notes about … and list open questions',
];

/** The whole agent surface. The placement changes details of the look only, never what the surface does. */
export function AgentPane(props: { app: App; controller: AgentController; placement: AgentPlacement }) {
  const session = () => props.controller.session();
  const provider = () => PROVIDERS[props.controller.consent.consent().provider];
  const running = () => (session()?.status() ?? 'idle') !== 'idle';
  /** Null while a turn runs: it keeps its own process, and its transcript can hold an open approval. */
  const notFound = () => {
    if (running()) return null;
    const info = props.controller.cli();
    return info && !info.found ? info : null;
  };
  const pending = createMemo(() => {
    const items = session()?.items ?? [];
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i];
      if (item.kind === 'tool' && item.status === 'awaiting-approval' && item.approval) return item.approval.title;
    }
    return '';
  });

  const modeMenu = (e: MouseEvent) => {
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const current = props.controller.consent.consent().mode;
    props.app.ui.menu(
      (Object.keys(MODE_LABEL) as PermissionMode[]).map((mode) => ({ label: MODE_LABEL[mode], description: MODE_HELP[mode], checked: mode === current, onClick: () => props.controller.consent.update({ mode }) })),
      { x: box.left, y: box.bottom },
    );
  };

  const moreMenu = (e: MouseEvent) => {
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const id = session()?.id;
    const entry = props.controller.entries().find((x) => x.id === id);
    props.app.ui.menu(
      [
        { label: 'Open conversation note', icon: 'file-text', disabled: !entry?.notePath, onClick: () => void props.controller.openConversationNote(entry!.id) },
        { label: 'Delete conversation', icon: 'trash-2', danger: true, disabled: !entry, onClick: () => void props.controller.deleteConversation(entry!.id) },
      ],
      { x: box.left, y: box.bottom },
    );
  };

  const title = () => session()?.title() || 'New conversation';
  const usage = () => {
    const u = session()?.usage();
    if (!u) return '';
    const share = u.contextWindow ? Math.round((u.contextTokens / u.contextWindow) * 100) : 0;
    const cost = (u.costUsd ?? 0).toFixed(2);
    return [share ? `Context ${share}%` : '', cost === '0.00' ? '' : `$${cost}`].filter(Boolean).join(' · ');
  };

  const mode = () => MODE_LABEL[props.controller.consent.consent().mode];
  const openSettings = () => <Button onClick={() => props.app.ui.openSettings('agent')}>Open settings</Button>;

  return (
    <div class="ag" data-placement={props.placement}>
      <Show when={props.controller.available} fallback={<div class="ps-note">The agent is not available for this vault. It needs a vault folder on this computer.</div>}>
        <div class="ps-toolbar ag-header">
          <span class="ps-toolbar-title" title={title()}>{title()}</span>
          <IconButton icon="history" label="History" onClick={() => void showHistory(props.app, props.controller)} />
          <IconButton icon="square-pen" label="New conversation" onClick={() => void props.controller.newConversation()} />
          <IconButton icon="more-horizontal" label="More" aria-haspopup="menu" onClick={moreMenu} />
        </div>
        <Show when={props.controller.noteConversation()}>
          {(entry) => (
            <div class="ag-continue">
              <Button onClick={() => void props.controller.openConversation(entry().id)}>Continue this conversation</Button>
            </div>
          )}
        </Show>

        <Show
          when={!notFound()}
          fallback={
            <div class="ag-setup">
              <p class="ag-setup-title">{notFound()?.path ? `${provider().name} could not run` : `${provider().name} was not found`}</p>
              <p class="ag-setup-error">{notFound()?.error ?? notFound()?.path}</p>
              <p class="ag-setup-error">{provider().install} <InstallLink url={provider().url} /></p>
              <div class="ag-setup-buttons">
                <Button variant="primary" onClick={() => props.controller.recheck()}>Check again</Button>
                {openSettings()}
              </div>
            </div>
          }
        >
          <Show
            when={session()}
            keyed
            fallback={
              <div class="ag-setup">
                <Show when={!props.controller.refusal()} fallback={
                  <>
                    <p class="ag-setup-title">{provider().name} cannot start in this vault</p>
                    <p class="ag-setup-error">{props.controller.refusal()}</p>
                    <div class="ag-setup-buttons">{openSettings()}</div>
                  </>
                }>
                  <p class="ag-setup-title">Ask {provider().name} about your notes</p>
                  <For each={EXAMPLE_PROMPTS}>
                    {(prompt) => (
                      <button type="button" class="ag-example" onClick={() => { props.controller.setDraft(prompt); props.controller.focusComposer(); }}>{prompt}</button>
                    )}
                  </For>
                </Show>
                <Show when={props.controller.entries().length}>
                  <p class="ag-setup-title ag-recent-title">Recent conversations</p>
                  <For each={props.controller.entries().slice(0, 5)}>
                    {(entry) => (
                      <button type="button" class="ag-recent ag-recent-row" onClick={() => void props.controller.openConversation(entry.id)}>
                        <span class="ag-recent-name">{entry.title}</span>
                        <span class="ag-recent-date">{relativeDate(entry.updatedAt)}</span>
                      </button>
                    )}
                  </For>
                </Show>
              </div>
            }
          >
            {(s) => <Transcript app={props.app} controller={props.controller} session={s} />}
          </Show>
        </Show>

        <Show when={session() && !running() && !notFound() && props.controller.refusal()}>
          <div class="ag-refusal">
            <span>{props.controller.refusal()}</span>
            {openSettings()}
          </div>
        </Show>
        <div class="ag-sr" aria-live="polite">{pending() ? `The agent asks: ${pending()}` : ''}</div>
        <div class="ag-status">
          <Show when={running()}>
            <span class="ag-pulse" aria-hidden="true" />
          </Show>
          <span class="ag-activity">{session()?.activity()}</span>
          <span class="ag-usage" title="Share of the model's memory used, and cost so far">{usage()}</span>
          <Button variant="ghost" class="ag-mode" aria-haspopup="menu" aria-label={`Permission mode: ${mode()}`} onClick={modeMenu}>
            {mode()}
            <Icon name="chevron-down" size={12} />
          </Button>
        </div>
        <Composer app={props.app} controller={props.controller} />
      </Show>
    </div>
  );
}
