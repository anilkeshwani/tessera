import type { App } from '@/core/app';
import type { ViewDefinition } from '@/ui/api';
import type { GitStore, OpenDiff, OpenHistory } from '../api';
import { createGitFlows } from '../flows';
import { HistoryView } from './HistoryView';
import { HISTORY_VIEW_TYPE } from './open';
import '../history.css';

/**
 * The history tab as a view definition. The feature registers it with
 * `app.workspace.registerView(historyViewDefinition(app, store, { openDiff, openHistory }))`.
 */
export function historyViewDefinition(app: App, store: GitStore, deps: { openDiff: OpenDiff; openHistory: OpenHistory }): ViewDefinition {
  const flows = createGitFlows(app, store, deps);
  return {
    type: HISTORY_VIEW_TYPE,
    icon: 'history',
    title: (state) => {
      const p = typeof state.state?.path === 'string' ? state.state.path : '';
      return p ? `History of ${p.replace(/^.*\//, '')}` : 'History';
    },
    component: (props) => <HistoryView app={app} store={store} flows={flows} openDiff={deps.openDiff} leaf={props.leaf} />,
  };
}
