import { createSignal, type Accessor } from 'solid-js';
import type { App } from '@/core/app';
import type { EditorHandle } from '@/editor/api';
import { localDeviceStore, vaultIdentity } from '@/features/customize/plugins/deviceStore';
import { AGENT_PROVIDER_NAMES, type AgentProvider, isAgentProvider } from '@/platform/agentNative';
import type { PaneDefinition, ViewState } from '@/ui/api';

// The startup stub in `lazyFeatures.ts` imports this module, so it must not import the agent itself.

/** The sidebar of the docked agent. */
export type AgentSide = 'left' | 'right';
/** Where an agent surface is drawn. */
export type AgentPlacement = AgentSide | 'tab';

export const SIDES: readonly AgentSide[] = ['right', 'left'];
export const SIDE_LABEL: Record<AgentSide, string> = { right: 'Right sidebar', left: 'Left sidebar' };

export const SIDE_COMMANDS: readonly { id: string; name: string; icon: string; side: AgentSide }[] = [
  { id: 'agent:move-left', name: 'Agent: Move to left sidebar', icon: 'panel-left', side: 'left' },
  { id: 'agent:move-right', name: 'Agent: Move to right sidebar', icon: 'panel-right', side: 'right' },
];

export const AGENT_PANE = 'agent';
export const AGENT_VIEW = 'agent';

/** View state of an agent tab. `title` is that of the conversation, for a tab whose agent has not started yet. */
export interface AgentTabState {
  conversation?: string;
  title?: string;
  provider?: AgentProvider;
}

/** The state comes from the saved layout, which can be damaged. */
export function agentTabState({ state }: Pick<ViewState, 'state'>): AgentTabState {
  const { conversation, title, provider } = state ?? {};
  return {
    ...(typeof conversation === 'string' ? { conversation } : {}),
    ...(typeof title === 'string' ? { title } : {}),
    ...(isAgentProvider(provider) ? { provider } : {}),
  };
}

export const AGENT_VIEW_SPEC = {
  type: AGENT_VIEW,
  icon: 'sparkles',
  keepsTab: true,
  title(view: ViewState): string {
    const { title, provider } = agentTabState(view);
    return [title, provider && AGENT_PROVIDER_NAMES[provider]].filter(Boolean).join(' · ') || 'Agent';
  },
  /** One conversation is shown in one place, so the new tab starts another. */
  splitState: (view: ViewState): ViewState => ({ type: AGENT_VIEW, state: { provider: agentTabState(view).provider } }),
};

/** The sidebar pane without its component. */
export const agentPane = (side: AgentSide): Omit<PaneDefinition, 'component'> => ({ id: AGENT_PANE, title: 'Agent', icon: 'sparkles', side, order: 5 });

export interface PlacementStore {
  readonly side: Accessor<AgentSide>;
  setSide(side: AgentSide): void;
  /** The conversation the docked agent showed last. */
  dockedConversation(): string | null;
  setDockedConversation(id: string | null): void;
}

/** One per app, so that the startup stub and the feature agree even when another window changes the stored value. */
const stores = new WeakMap<App, PlacementStore>();

/**
 * Stored for this vault on this device. The side is not a synced setting, because the best one depends on the
 * size of this computer's screen.
 */
export function placementStore(app: App): PlacementStore {
  let store = stores.get(app);
  if (!store) {
    const device = localDeviceStore();
    const sideKey = `tessera:agent-placement:${vaultIdentity(app)}`;
    const conversationKey = `tessera:agent-docked:${vaultIdentity(app)}`;
    const [side, setSide] = createSignal(SIDES.find((s) => s === device.get(sideKey)) ?? 'right');
    store = {
      side,
      setSide(next) {
        device.set(sideKey, next);
        setSide(next);
      },
      dockedConversation: () => device.get(conversationKey) || null,
      setDockedConversation: (id) => device.set(conversationKey, id ?? ''),
    };
    stores.set(app, store);
  }
  return store;
}

/** The note the user works on. While an agent tab has the focus, that is the one in the tab focused before. */
export function noteInView({ workspace }: App): { path: string; editor: EditorHandle | null } | null {
  const path = workspace.activeFile();
  if (path) return { path, editor: workspace.activeEditor() };
  if (!workspace.activeLeaf()) return null;
  const leaf = workspace.noteLeaf();
  const file = leaf?.viewState().file;
  return file ? { path: file, editor: leaf!.editor } : null;
}
