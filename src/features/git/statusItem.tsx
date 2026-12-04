import { Show } from 'solid-js';
import type { App } from '@/core/app';
import { Icon } from '@/ui/Icon';
import type { StatusBarItem } from '@/ui/api';
import type { GitStore, OpenDiff, OpenHistory } from './api';
import { createGitFlows } from './flows';
import { shortHash } from './history/format';
import './history.css';

type Deps = { openDiff: OpenDiff; openHistory: OpenHistory };

/** Pulls, then pushes when commits are ahead. Without an upstream the branch is published instead. */
export async function syncRepository(app: App, store: GitStore, deps: Deps): Promise<void> {
  const status = store.status();
  if (!status?.branch) {
    app.ui.notice('Check out a branch to sync it', { kind: 'error' });
    return;
  }
  if (!status.upstream) {
    await createGitFlows(app, store, deps).publishBranch();
    return;
  }
  await store.run('Syncing...', async (git, id) => {
    await git.pull(id);
    const after = await git.status(id);
    if (after.ahead > 0) await git.push(id);
  });
}

export function GitStatusItem(props: { app: App; store: GitStore; deps: Deps; onSync?: () => void }) {
  const { app, store } = props;
  const flows = createGitFlows(app, store, props.deps);
  const status = () => store.status();
  const label = () => {
    const s = status();
    if (!s) return '';
    return s.branch ?? (s.head ? `detached ${shortHash(s.head)}` : 'No commits');
  };
  const dirty = () => (status()?.files.length ?? 0) > 0;
  const tooltip = () => {
    const s = status();
    if (!s) return '';
    const lines = [s.describe ? `Describe: ${s.describe}` : 'No commits yet'];
    if (s.upstream) lines.push(`Upstream: ${s.upstream}${s.ahead || s.behind ? ` (${s.ahead} ahead, ${s.behind} behind)` : ' (up to date)'}`);
    else if (s.branch) lines.push('No upstream branch');
    if (s.operation) lines.push(`A ${s.operation} is in progress`);
    if (dirty()) lines.push(`${s.files.length} changed file${s.files.length === 1 ? '' : 's'}`);
    return lines.join('\n');
  };
  const busy = () => store.busy() !== null;
  return (
    <Show when={store.repo()?.root && status()}>
      <span class="gh-status-item">
        <button type="button" class="gh-status-btn" title={tooltip()} aria-label={`Branch ${label()}. Check out another branch`} onClick={() => void flows.checkoutPicker()}>
          <Icon name="git-branch" size={13} />
          <span>{label()}</span>
          <Show when={dirty()}>
            <span class="gh-status-dirty" role="img" aria-label="Uncommitted changes" />
          </Show>
          <Show when={status()!.ahead || status()!.behind}>
            <span class="gh-status-counts">
              {status()!.behind ? `↓${status()!.behind}` : ''}
              {status()!.behind && status()!.ahead ? ' ' : ''}
              {status()!.ahead ? `↑${status()!.ahead}` : ''}
            </span>
          </Show>
          <Show when={status()!.operation}>
            <span class="gh-status-counts">{status()!.operation}</span>
          </Show>
        </button>
        <button
          type="button"
          class="gh-status-btn"
          classList={{ 'is-busy': busy() }}
          disabled={busy()}
          title={store.busy() ?? 'Sync changes'}
          aria-label="Sync changes"
          onClick={() => (props.onSync ? props.onSync() : void syncRepository(app, store, props.deps))}
        >
          <Icon name="refresh-cw" size={13} />
        </button>
      </span>
    </Show>
  );
}

/** The registration for `app.workspace.registerStatusBarItem`. The component hides itself outside a repository. */
export function gitStatusBarItem(app: App, store: GitStore, deps: Deps, opts: { order?: number; onSync?: () => void } = {}): StatusBarItem {
  return { id: 'git:status', order: opts.order ?? 5, component: () => <GitStatusItem app={app} store={store} deps={deps} onSync={opts.onSync} /> };
}
