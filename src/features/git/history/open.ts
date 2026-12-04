import type { App } from '@/core/app';
import type { OpenHistory } from '../api';

/** The view type the Git feature registers for the history tab. */
export const HISTORY_VIEW_TYPE = 'git-history';

/**
 * Opens the history view, reusing the open tab. `path` is a repository-relative file path (as in
 * `GitFileChange.path`) and limits the log to that file's history.
 */
export const openHistory: OpenHistory = (app: App, opts) => {
  app.workspace.openView(HISTORY_VIEW_TYPE, { state: { path: opts?.path ?? null } });
};
