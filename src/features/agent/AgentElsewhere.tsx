import type { App } from '@/core/app';
import { Button } from '@/ui/primitives/controls';
import { PLACEMENT_LABEL, revealAgent, type AgentPlacement } from './placementStore';

/** Shown in an agent tab that a saved layout brings back while the agent is in a sidebar. */
export function AgentElsewhere(props: { app: App; placement: AgentPlacement }) {
  return (
    <div class="ag" data-placement="tab">
      <div class="ag-setup">
        <p class="ag-setup-title">The agent is in the {PLACEMENT_LABEL[props.placement].toLowerCase()}</p>
        <div class="ag-setup-buttons">
          <Button variant="primary" onClick={() => revealAgent(props.app)}>Show agent</Button>
        </div>
      </div>
    </div>
  );
}
