import { createComponent } from 'solid-js';
import type { App } from '@/core/app';
import { basename } from '@/core/path';
import type { ViewDefinition } from '@/ui/api';
import type { AgentCheckpoints } from '../types';
import { parseState, ReviewView } from './ReviewView';
import './review.css';

export const REVIEW_VIEW = 'agent-review';

/** Plain JSON view state. */
export interface ReviewState {
  from: string;
  path: string;
  /** Id of the conversation whose changes are shown. */
  conversation: string;
}

export interface ReviewDeps {
  app: App;
  checkpoints: AgentCheckpoints;
  /** Reactive. */
  turnRunning(conversation: string): boolean;
  /** Runs what puts files back. Rejects while an agent works, and no agent starts a turn meanwhile. */
  revert<T>(fn: () => Promise<T>): Promise<T>;
  /** Called with the paths the user reverted, fully or in part, so the agent can be told. */
  onReverted(conversation: string, paths: string[]): void;
  /** False for a symbolic link, or a path that leads through one. */
  isPlainFile(path: string): Promise<boolean>;
}

export function reviewViewDefinition(deps: ReviewDeps): ViewDefinition {
  return {
    type: REVIEW_VIEW,
    icon: 'git-compare',
    title: (s) => {
      const state = parseState(s.state);
      return state ? `Review ${basename(state.path)}` : 'Review';
    },
    component: (props) => createComponent(ReviewView, { deps, get leaf() { return props.leaf; } }),
  };
}

export function openReview(app: App, state: ReviewState): void {
  // No target: the workspace then reuses the open review tab and opens a new tab only when there is none.
  app.workspace.openView(REVIEW_VIEW, { state: { from: state.from, path: state.path, conversation: state.conversation } });
}
