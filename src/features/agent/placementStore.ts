import { createComputed, createRoot, createSignal, on, type Accessor } from 'solid-js';
import type { App } from '@/core/app';
import type { EditorHandle } from '@/editor/api';
import { localDeviceStore, vaultIdentity } from '@/features/customize/plugins/deviceStore';
import type { Leaf, PaneDefinition } from '@/ui/api';

// The startup stub in `lazyFeatures.ts` imports this module, so it must not import the agent itself.

/** Where the agent surface lives. */
export type AgentPlacement = 'left' | 'right' | 'tab';

export const PLACEMENTS: readonly AgentPlacement[] = ['right', 'left', 'tab'];
export const PLACEMENT_LABEL: Record<AgentPlacement, string> = { right: 'Right sidebar', left: 'Left sidebar', tab: 'Tab' };
export const DEFAULT_PLACEMENT: AgentPlacement = 'right';

export const PLACEMENT_COMMANDS: readonly { id: string; name: string; icon: string; placement: AgentPlacement }[] = [
  { id: 'agent:move-left', name: 'Agent: Move to left sidebar', icon: 'panel-left', placement: 'left' },
  { id: 'agent:move-right', name: 'Agent: Move to right sidebar', icon: 'panel-right', placement: 'right' },
  { id: 'agent:move-tab', name: 'Agent: Move to a tab', icon: 'sparkles', placement: 'tab' },
];

export const AGENT_PANE = 'agent';
export const AGENT_VIEW = 'agent';
export const AGENT_VIEW_SPEC = { type: AGENT_VIEW, icon: 'sparkles', title: () => 'Agent' };

/** The sidebar panes of a placement, without their component. */
export function agentPanes(placement: AgentPlacement): Omit<PaneDefinition, 'component'>[] {
  return placement === 'tab' ? [] : [{ id: AGENT_PANE, title: 'Agent', icon: 'sparkles', side: placement, order: 80 }];
}

const NAMESPACE = 'tessera:agent-placement:';

export interface PlacementStore {
  readonly placement: Accessor<AgentPlacement>;
  set(placement: AgentPlacement): void;
  /** Open tabs in the order they last had the focus, the latest first, without the agent's own. */
  readonly focused: Accessor<readonly Leaf[]>;
}

const isAgent = (leaf: Leaf | null) => leaf?.viewState().type === AGENT_VIEW;

/** Runs as long as the app, because the agent can be opened long after the note it is asked about. */
function trackFocus({ workspace }: App): Accessor<readonly Leaf[]> {
  const [focused, setFocused] = createSignal<readonly Leaf[]>([]);
  createRoot(() =>
    createComputed(
      on(workspace.activeLeaf, (leaf) => {
        if (!leaf || isAgent(leaf)) return;
        const open = new Set(workspace.leaves());
        setFocused((before) => [leaf, ...before.filter((l) => l !== leaf && open.has(l))]);
      }),
    ),
  );
  return focused;
}

/** One per app, so that the startup stub and the feature agree even when another window changes the stored value. */
const stores = new WeakMap<App, PlacementStore>();

/**
 * The stored choice for this vault on this device. It is not a synced setting, because the best place
 * depends on the size of this computer's screen.
 */
export function placementStore(app: App): PlacementStore {
  let store = stores.get(app);
  if (!store) {
    const device = localDeviceStore();
    const key = NAMESPACE + vaultIdentity(app);
    const [placement, setPlacement] = createSignal(PLACEMENTS.find((p) => p === device.get(key)) ?? DEFAULT_PLACEMENT);
    store = {
      placement,
      focused: trackFocus(app),
      set(next) {
        device.set(key, next);
        setPlacement(next);
      },
    };
    stores.set(app, store);
  }
  return store;
}

/** Shows the agent wherever it is. */
export function revealAgent(app: App): void {
  if (placementStore(app).placement() !== 'tab') return app.workspace.revealPane(AGENT_PANE);
  const isNew = !app.workspace.leaves().some((l) => l.viewState().type === AGENT_VIEW);
  const leaf = app.workspace.openView(AGENT_VIEW);
  // A pinned tab stays when a link in an answer or a file in the explorer is opened from it.
  if (isNew) leaf.setPinned(true);
}

/** The note the user works on. While the agent's own tab has the focus, that is the one in the tab focused before. */
export function noteInView(app: App): { path: string; editor: EditorHandle | null } | null {
  const { workspace } = app;
  const path = workspace.activeFile();
  if (path) return { path, editor: workspace.activeEditor() };
  if (!isAgent(workspace.activeLeaf())) return null;
  const withFile = workspace.leaves().filter((l) => l.viewState().file);
  // After a start with the agent in front no note had the focus yet, and only a single one leaves no doubt.
  const leaf = placementStore(app).focused().find((l) => withFile.includes(l)) ?? (withFile.length === 1 ? withFile[0] : null);
  return leaf && { path: leaf.viewState().file!, editor: leaf.editor };
}
