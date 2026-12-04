import type { App } from '@/core/app';
import type { OpenDiffSpec } from '../api';

export const DIFF_VIEW = 'git-diff';

/** Opens a diff in the diff tab, reusing an open one as VS Code's preview editor does. */
export function openDiff(app: App, spec: OpenDiffSpec, opts: { target?: 'tab' } = {}): void {
  app.workspace.openView(DIFF_VIEW, { state: { spec }, target: opts.target });
}

export function specOf(state: Record<string, unknown> | undefined): OpenDiffSpec | null {
  const s = state?.spec as OpenDiffSpec | undefined;
  return s && typeof s === 'object' && s.request && typeof s.title === 'string' ? s : null;
}
