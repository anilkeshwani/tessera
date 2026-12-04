import { createSignal, onCleanup, Show } from 'solid-js';
import type { App } from '@/core/app';
import { Icon } from '@/ui/Icon';
import type { StatusBarItem } from '@/ui/api';
import type { GitStore, OpenDiff, OpenHistory } from './api';
import { createGitFlows } from './flows';
import { branchLabel, stateWords, statusTooltip as tooltip } from './entryModel';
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
  const status = () => store.status();
  const dirty = () => (status()?.files.length ?? 0) > 0;
  const busy = () => store.busy() !== null;
  const [open, setOpen] = createSignal(false);
  let button!: HTMLButtonElement;
  let watch: ReturnType<typeof setInterval> | undefined;
  // Bumped on cleanup and on each request, so a menu whose model was still loading is dropped.
  let request = 0;

  // The menu model loads on first use, so the status bar carries only the button.
  const openMenu = async () => {
    const s = status();
    if (!s) return;
    const mine = ++request;
    const { statusMenu } = await import('./entryMenu');
    if (mine !== request) return;
    const file = app.workspace.activeFile();
    const items = statusMenu({
      status: s,
      activePath: file ? store.toRepoPath(file) : null,
      busy: busy(),
      run: (id) => app.commands.execute(id),
      hotkey: (id) => app.commands.keyLabel(id),
    });
    const r = button.getBoundingClientRect();
    setOpen(true);
    app.ui.menu(items, { x: r.left, y: r.top });
    // The menu does not report that it closed, so the pressed state follows its layer.
    clearInterval(watch);
    watch = setInterval(() => {
      if (document.querySelector('.menu-layer')) return;
      clearInterval(watch);
      setOpen(false);
    }, 150);
  };
  onCleanup(() => {
    request++;
    clearInterval(watch);
  });

  return (
    <Show when={store.repo()?.root && status()}>
      <span class="gh-status-item">
        <button
          ref={button}
          type="button"
          class="gh-status-btn"
          classList={{ 'is-open': open() }}
          title={tooltip(status()!)}
          aria-label={`Git: ${stateWords(status()!)}. Open Git menu`}
          aria-haspopup="menu"
          aria-expanded={open()}
          onClick={() => void openMenu()}
          onKeyDown={(e) => {
            if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              e.preventDefault();
              void openMenu();
            }
          }}
        >
          <Icon name="git-branch" size={13} />
          <span>{branchLabel(status()!)}</span>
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
