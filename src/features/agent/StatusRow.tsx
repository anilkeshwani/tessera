import { Show, type JSX } from 'solid-js';
import type { App } from '@/core/app';
import type { MenuItem } from '@/ui/api';
import { Icon } from '@/ui/Icon';
import { Button } from '@/ui/primitives/controls';
import type { AgentController } from './controller';
import type { AgentHub } from './hub';
import { PROVIDER_IDS, providerFacts, PROVIDERS } from './providers';
import type { AgentCliInfo, AgentProvider, PermissionMode } from './types';

export const MODE_LABEL: Record<PermissionMode, string> = { ask: 'Ask before changes', 'accept-edits': 'Edit without asking', 'read-only': 'Read only' };

const MODE_ICON: Record<PermissionMode, string> = { ask: 'list-checks', 'accept-edits': 'square-pen', 'read-only': 'lock' };

export const MODE_HELP: Record<PermissionMode, string> = {
  ask: 'Every write and every command asks first.',
  'accept-edits': 'Edits to files inside the vault are allowed. Commands and anything else ask.',
  'read-only': 'Writes and commands are refused without asking.',
};

/** Whether a provider can be used, in two or three words. */
export function availability(provider: AgentProvider, info: AgentCliInfo | undefined): string {
  if (!info) return 'Looking for it...';
  if (info.found) return 'Installed';
  return info.path ? 'Could not run' : provider === 'codex-api' ? 'Not set up' : 'Not installed';
}

export const factsOf = (hub: AgentHub, provider: AgentProvider) => providerFacts(provider, { ...hub.consent.consent(), excluding: hub.excluding() });

function providerItems({ hub, provider, chooseProvider }: AgentController): MenuItem[] {
  return PROVIDER_IDS.map((id) => {
    const info = hub.probes.info(id);
    const missing = info?.found === false;
    const [folders, shell] = factsOf(hub, id);
    return {
      label: PROVIDERS[id].name,
      description: missing ? `${availability(id, info)}. ${info.error ?? PROVIDERS[id].install}` : `${folders.text}. ${shell.text}.`,
      checked: id === provider(),
      disabled: missing,
      onClick: () => chooseProvider(id),
    };
  });
}

/** `short` stands for the value where that has no room. */
function MenuButton(props: { app: App; label: string; title?: string; short: JSX.Element; value: string; items: () => MenuItem[]; onOpen?: () => void }) {
  const open = (button: HTMLElement) => {
    props.onOpen?.();
    const box = button.getBoundingClientRect();
    props.app.ui.menu(props.items(), { x: box.left, y: box.bottom });
  };
  return (
    <Button variant="ghost" class="ag-pick" title={`${props.title ?? props.label}: ${props.value}`} aria-haspopup="menu" aria-label={`${props.label}: ${props.value}`} onClick={(e) => open(e.currentTarget)}>
      <span class="ag-pick-short" aria-hidden="true">{props.short}</span>
      <span class="ag-pick-value">{props.value}</span>
      <Icon name="chevron-down" size={12} class="ag-pick-chevron" />
    </Button>
  );
}

/** What the agent does and has used, and the choices for the next message. */
export function StatusRow(props: { app: App; agent: AgentController }) {
  const { hub } = props.agent;
  const session = () => props.agent.session();
  const mode = () => hub.consent.consent().mode;
  const usage = () => {
    const u = session()?.usage();
    if (!u) return '';
    const share = u.contextWindow ? Math.round((u.contextTokens / u.contextWindow) * 100) : 0;
    const cost = (u.costUsd ?? 0).toFixed(2);
    return [share ? `Context ${share}%` : '', cost === '0.00' ? '' : `$${cost}`].filter(Boolean).join(' · ');
  };
  const modeItems = () =>
    (Object.keys(MODE_LABEL) as PermissionMode[]).map((m) => ({ label: MODE_LABEL[m], description: MODE_HELP[m], checked: m === mode(), onClick: () => hub.consent.update({ mode: m }) }));

  return (
    <div class="ag-status">
      <div class="ag-progress">
        <Show when={(session()?.status() ?? 'idle') !== 'idle'}>
          <span class="ag-pulse" aria-hidden="true" />
        </Show>
        <span class="ag-activity">{session()?.activity()}</span>
        <span class="ag-usage" title="Share of the model's memory used, and cost so far">{usage()}</span>
      </div>
      <div class="ag-picks">
        <MenuButton app={props.app} label="Provider" title="Provider of the next message" short={PROVIDERS[props.agent.provider()].mark} value={PROVIDERS[props.agent.provider()].name} items={() => providerItems(props.agent)} onOpen={hub.probes.findMissing} />
        <MenuButton app={props.app} label="Permission mode" short={<Icon name={MODE_ICON[mode()]} size={14} />} value={MODE_LABEL[mode()]} items={modeItems} />
      </div>
    </div>
  );
}
