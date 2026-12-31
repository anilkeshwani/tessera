import { createComponent, type Accessor } from 'solid-js';
import type { App } from '@/core/app';
import { AgentElsewhere } from './AgentElsewhere';
import { AgentPane } from './AgentPane';
import type { AgentController } from './controller';
import { AGENT_VIEW, AGENT_VIEW_SPEC, agentPanes, placementStore, revealAgent, type AgentPlacement } from './placementStore';

/**
 * Registers the agent surface in one host and returns its removal. The conversation lives in the
 * controller, so removing the surface ends nothing.
 */
export function mountAgent(app: App, controller: AgentController, placement: AgentPlacement): () => void {
  const surface = () => createComponent(AgentPane, { app, controller, placement });
  const offs = [
    ...agentPanes(placement).map((pane) => app.workspace.registerPane({ ...pane, component: surface })),
    // Registered in every placement: a saved layout or a reopened tab can bring an agent tab back.
    app.workspace.registerView({ ...AGENT_VIEW_SPEC, component: placement === 'tab' ? surface : () => createComponent(AgentElsewhere, { app, placement }) }),
  ];
  return () => {
    for (const off of offs) off();
  };
}

export interface AgentHost {
  readonly placement: Accessor<AgentPlacement>;
  /** Moves the surface, stores the choice and shows the surface in its new place. */
  moveTo(placement: AgentPlacement): void;
  dispose(): void;
}

export function createAgentHost(app: App, controller: AgentController): AgentHost {
  const store = placementStore(app);
  let unmount = mountAgent(app, controller, store.placement());
  return {
    placement: store.placement,
    moveTo(next) {
      if (next !== store.placement()) {
        for (const leaf of app.workspace.leaves()) if (leaf.viewState().type === AGENT_VIEW) leaf.close();
        unmount();
        store.set(next);
        unmount = mountAgent(app, controller, next);
      }
      revealAgent(app);
    },
    // Open agent tabs stay, so that the saved layout brings them back at the next start.
    dispose: () => unmount(),
  };
}
