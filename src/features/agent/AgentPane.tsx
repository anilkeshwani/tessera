import { createMemo, For, Show } from 'solid-js';
import type { App } from '@/core/app';
import { Icon } from '@/ui/Icon';
import { Button, IconButton } from '@/ui/primitives/controls';
import { Composer } from './Composer';
import type { AgentController } from './controller';
import { relativeDate, showHistory } from './history';
import { Transcript } from './Transcript';
import type { PermissionMode } from './types';

export const MODE_LABEL: Record<PermissionMode, string> = { ask: 'Ask before changes', 'accept-edits': 'Accept edits', 'read-only': 'Read only' };

export const EXAMPLE_PROMPTS = [
  'Summarize the note I have open',
  'Which notes link to this one, and what do they say about it?',
  'Find notes about … and list open questions',
];

export function AgentPane(props: { app: App; controller: AgentController }) {
  let root!: HTMLDivElement;
  const session = () => props.controller.session();
  const notFound = () => {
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
  const focusApproval = () => {
    const button = root.querySelector<HTMLButtonElement>('.ag-approval button');
    button?.focus();
    return !!button;
  };

  const modeMenu = (e: MouseEvent) => {
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const current = props.controller.consent.consent().mode;
    props.app.ui.menu(
      (Object.keys(MODE_LABEL) as PermissionMode[]).map((mode) => ({ label: MODE_LABEL[mode], checked: mode === current, onClick: () => props.controller.consent.update({ mode }) })),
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

  const usage = () => {
    const u = session()?.usage();
    if (!u) return '';
    return [u.contextWindow ? `Context ${Math.round((u.contextTokens / u.contextWindow) * 100)}%` : '', u.costUsd === null ? '' : `$${u.costUsd.toFixed(2)}`].filter(Boolean).join(' · ');
  };

  return (
    <div ref={root} class="ag">
      <Show when={props.controller.available} fallback={<div class="ps-note">The agent is not available for this vault. It needs a vault folder on this computer.</div>}>
        <div class="ps-toolbar ag-header">
          <span class="ps-toolbar-title">{session()?.title() || 'New conversation'}</span>
          <Button variant="ghost" class="ag-mode" aria-haspopup="menu" aria-label={`Permission mode: ${MODE_LABEL[props.controller.consent.consent().mode]}`} onClick={modeMenu}>
            {MODE_LABEL[props.controller.consent.consent().mode]}
            <Icon name="chevron-down" size={12} />
          </Button>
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
              <p class="ag-setup-title">Claude Code was not found</p>
              <p class="ag-setup-error">{notFound()?.error ?? notFound()?.path}</p>
              <div class="ag-setup-buttons">
                <Button onClick={() => props.controller.recheck()}>Check again</Button>
                <Button onClick={() => props.app.ui.openSettings('agent')}>Open settings</Button>
              </div>
            </div>
          }
        >
          <Show
            when={session()}
            keyed
            fallback={
              <div class="ag-setup">
                <p class="ag-setup-title">Ask about your notes</p>
                <For each={EXAMPLE_PROMPTS}>
                  {(prompt) => (
                    <button type="button" class="ag-example" onClick={() => { props.controller.setDraft(prompt); props.controller.focusComposer(); }}>{prompt}</button>
                  )}
                </For>
                <Show when={props.controller.entries().length}>
                  <p class="ag-setup-title ag-recent-title">Recent conversations</p>
                  <For each={props.controller.entries().slice(0, 5)}>
                    {(entry) => (
                      <button type="button" class="ag-example ag-recent" onClick={() => void props.controller.openConversation(entry.id)}>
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

        <div class="ag-sr" aria-live="polite">{pending() ? `The agent asks: ${pending()}` : ''}</div>
        <div class="ag-status">
          <Show when={session() && session()!.status() !== 'idle'}>
            <span class="ag-pulse" aria-hidden="true" />
          </Show>
          <span class="ag-activity">{session()?.activity()}</span>
          <span class="ag-usage">{usage()}</span>
        </div>
        <Composer app={props.app} controller={props.controller} focusApproval={focusApproval} />
      </Show>
    </div>
  );
}
