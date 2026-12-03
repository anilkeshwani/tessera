import { lazy, Suspense } from 'solid-js';
import type { App, Feature } from '@/core/app';
import type { ViewProps } from '@/ui/api';

// The view, renderers and d3-force load on first use.
const GlobalGraphView = lazy(() => import('./GraphView').then((m) => ({ default: m.GlobalGraphView })));
const LocalGraph = lazy(() => import('./GraphView').then((m) => ({ default: m.LocalGraph })));

function Loading() {
  return <div class="gr-loading" style={{ position: 'absolute', inset: '0' }} />;
}

export const graphFeature: Feature = {
  id: 'graph',
  name: 'Graph view',
  description: 'Shows notes and the links between them as an interactive graph, globally or around the active note.',
  defaultOn: true,
  setup(app: App) {
    const offs: (() => void)[] = [];

    offs.push(
      app.workspace.registerView({
        type: 'graph',
        icon: 'waypoints',
        title: () => 'Graph view',
        component: (props: ViewProps) => (
          <Suspense fallback={<Loading />}>
            <GlobalGraphView app={app} leaf={props.leaf} />
          </Suspense>
        ),
      }),
      app.workspace.registerView({
        type: 'localgraph',
        icon: 'git-fork',
        title: (s) => {
          const c = typeof s.state?.center === 'string' ? s.state.center : null;
          return c ? `Local graph of ${c.replace(/^.*\//, '').replace(/\.md$/i, '')}` : 'Local graph';
        },
        component: (props: ViewProps) => {
          const fixed = () => {
            const c = props.leaf.viewState().state?.center;
            return typeof c === 'string' ? c : null;
          };
          return (
            <Suspense fallback={<Loading />}>
              <LocalGraph app={app} fixed={fixed()} />
            </Suspense>
          );
        },
      }),
      app.workspace.registerPane({
        id: 'localgraph',
        title: 'Local graph',
        icon: 'git-fork',
        side: 'right',
        order: 40,
        component: () => (
          <Suspense fallback={<Loading />}>
            <LocalGraph app={app} compact />
          </Suspense>
        ),
      }),
      app.workspace.registerRibbonAction({
        id: 'graph:open',
        title: 'Open graph view',
        icon: 'waypoints',
        order: 30,
        onClick: (ev) => app.workspace.openView('graph', { target: app.platform.isApple ? (ev.metaKey ? 'tab' : undefined) : ev.ctrlKey ? 'tab' : undefined }),
      }),
      app.commands.register({
        id: 'graph:open',
        name: 'Graph view: Open graph view',
        icon: 'waypoints',
        hotkeys: [{ modifiers: ['Mod'], key: 'g' }],
        run: () => void app.workspace.openView('graph'),
      }),
      app.commands.register({
        id: 'graph:open-local',
        name: 'Graph view: Open local graph',
        icon: 'git-fork',
        check: (checking) => {
          const file = app.workspace.activeFile();
          if (!file) return false;
          if (!checking) app.workspace.openView('localgraph', { target: 'split-right', state: { center: file } });
          return true;
        },
      }),
    );

    return () => {
      for (const off of offs) off();
    };
  },
};

export default graphFeature;
