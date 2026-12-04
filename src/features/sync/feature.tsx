import { createEffect, createSignal, lazy, onCleanup, Show, Suspense } from 'solid-js';
import type { App, Feature } from '@/core/app';
import { Icon } from '@/ui/Icon';
import { SyncController } from './controller';
import { describeStatus } from './status';
import './sync.css';

function openSetup(app: App, ctl: SyncController): void {
  void import('./SetupDialog').then(({ SetupDialog }) => {
    app.ui.modal({ title: ctl.config() ? 'Sync connection' : 'Set up sync', class: 'sy-modal', content: (close) => <SetupDialog app={app} ctl={ctl} close={close} /> });
  });
}

function openActivity(app: App, ctl: SyncController): void {
  void import('./HistoryDialog').then(({ ActivityDialog }) => {
    app.ui.modal({ title: 'Sync activity', class: 'sy-modal', content: () => <ActivityDialog ctl={ctl} /> });
  });
}

function openHistory(app: App, ctl: SyncController, path: string): void {
  void import('./HistoryDialog').then(({ HistoryDialog }) => {
    app.ui.modal({ title: `History of ${path}`, class: 'sy-modal sy-modal-wide', content: (close) => <HistoryDialog app={app} ctl={ctl} path={path} close={close} /> });
  });
}

function StatusItem(props: { app: App; ctl: SyncController }) {
  const { app, ctl } = props;
  const [now, setNow] = createSignal(Date.now());
  const timer = setInterval(() => setNow(Date.now()), 30_000);
  onCleanup(() => clearInterval(timer));
  const s = () => ctl.status();
  // The Git feature refuses its own writes while a sync runs: both write the same index and branch ref.
  createEffect(() => window.dispatchEvent(new CustomEvent('tessera:sync-busy', { detail: s().state === 'syncing' })));
  const icon = () => (s().state === 'error' ? 'info' : 'refresh-cw');
  const short = () => {
    const st = s();
    if (st.state === 'syncing') return describeStatus(st, now());
    if (st.state === 'error') return st.needsAttention ? 'Sync needs attention' : 'Sync failed';
    if (st.ahead) return `${st.ahead} to send`;
    return st.lastSync ? describeStatus({ ...st, pendingEdits: 0, ahead: 0, behind: 0 }, now()) : 'Not synced yet';
  };
  const menu = (ev: MouseEvent) =>
    app.ui.menu(
      [
        { label: s().state === 'error' ? 'Retry sync' : 'Sync now', icon: 'refresh-cw', disabled: s().state === 'syncing', onClick: () => void ctl.run('manual') },
        { label: 'Sync activity', icon: 'activity', onClick: () => openActivity(app, ctl) },
        { label: 'Sync settings', icon: 'settings', onClick: () => app.ui.openSettings('sync') },
      ],
      ev,
    );
  return (
    <Show when={s().state !== 'off'}>
      <button
        type="button"
        class="sy-status"
        classList={{ 'is-error': s().state === 'error', 'is-busy': s().state === 'syncing' }}
        title={describeStatus(s(), now())}
        aria-label={describeStatus(s(), now())}
        onClick={menu}
      >
        <Icon name={icon()} size={13} class={s().state === 'syncing' ? 'sy-spin' : ''} />
        <span>{short()}</span>
      </button>
    </Show>
  );
}

export const syncFeature: Feature = {
  id: 'sync',
  name: 'Sync',
  description: 'Syncs the vault between devices through a private git repository you own (GitHub, GitLab, Gitea or any HTTPS git server).',
  defaultOn: false,
  setup(app) {
    const ctl = new SyncController(app);
    void ctl.init().catch((err) => console.error('sync: could not start', err));
    const Tab = lazy(() => import('./SettingsTab'));
    const offs = [
      app.commands.register({
        id: 'sync:now',
        name: 'Sync: Sync now',
        icon: 'refresh-cw',
        run: () => {
          if (!ctl.config()) openSetup(app, ctl);
          else void ctl.run('manual');
        },
      }),
      app.commands.register({ id: 'sync:setup', name: 'Sync: Set up or edit connection', icon: 'git-branch', run: () => openSetup(app, ctl) }),
      app.commands.register({
        id: 'sync:activity',
        name: 'Sync: Show activity',
        icon: 'activity',
        check: (checking) => {
          if (!ctl.config()) return false;
          if (!checking) openActivity(app, ctl);
          return true;
        },
      }),
      app.commands.register({
        id: 'sync:file-history',
        name: 'Sync: Show history of the current note',
        icon: 'history',
        check: (checking) => {
          const path = app.workspace.activeFile();
          if (!ctl.config() || !path) return false;
          if (!checking) openHistory(app, ctl, path);
          return true;
        },
      }),
      app.workspace.registerRibbonAction({
        id: 'sync:now',
        title: 'Sync now',
        icon: 'refresh-cw',
        order: 90,
        onClick: () => (ctl.config() ? void ctl.run('manual') : openSetup(app, ctl)),
      }),
      app.workspace.registerStatusBarItem({ id: 'sync:status', order: 20, component: () => <StatusItem app={app} ctl={ctl} /> }),
      app.workspace.registerFileMenu((paths) =>
        ctl.config() && paths.length === 1 && app.vault.get(paths[0]) && !app.vault.get(paths[0])!.isFolder
          ? [{ label: 'Show sync history', icon: 'history', onClick: () => openHistory(app, ctl, paths[0]) }]
          : [],
      ),
      app.workspace.registerSettingsTab({
        id: 'sync',
        title: 'Sync',
        icon: 'refresh-cw',
        section: 'features',
        order: 5,
        component: () => (
          <Suspense fallback={<div class="settings-loading" />}>
            <Tab app={app} ctl={ctl} openSetup={() => openSetup(app, ctl)} openActivity={() => openActivity(app, ctl)} />
          </Suspense>
        ),
      }),
    ];
    return () => {
      offs.forEach((o) => o());
      ctl.dispose();
    };
  },
};
