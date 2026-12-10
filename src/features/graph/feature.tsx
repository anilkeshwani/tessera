import { lazy, Suspense } from 'solid-js';
import type { App, Feature } from '@/core/app';
import type { ViewProps } from '@/ui/api';
import { GRAPH_SETTINGS_PANE, GraphSettingsHub } from './settingsHub';
import { lazyComponent } from '@/ui/lazyComponent';

// The view, renderers and layout engine load on first use.
const GlobalGraphView = lazyComponent(() => import('./GraphView').then((m) => ({ default: m.GlobalGraphView })));
const LocalGraph = lazyComponent(() => import('./GraphView').then((m) => ({ default: m.LocalGraph })));
const GraphSettingsPane = lazy(() => import('./GraphSettingsPane').then((m) => ({ default: m.GraphSettingsPane })));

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
    const hub = new GraphSettingsHub(app);
    offs.push(() => hub.dispose());

    offs.push(
      app.workspace.registerView({
        type: 'graph',
        icon: 'waypoints',
        title: () => 'Graph view',
        component: (props: ViewProps) => (
          <Suspense fallback={<Loading />}>
            <GlobalGraphView app={app} leaf={props.leaf} hub={hub} />
          </Suspense>
        ),
      }),
      app.workspace.registerView({
        type: 'localgraph',
        icon: 'local-graph',
        title: (s) => {
          const c = typeof s.state?.center === 'string' ? s.state.center : null;
          return c ? `Local graph of ${app.titles?.get()?.displayTitle(c) ?? c.replace(/^.*\//, '').replace(/\.md$/i, '')}` : 'Local graph';
        },
        component: (props: ViewProps) => {
          const fixed = () => {
            const c = props.leaf.viewState().state?.center;
            return typeof c === 'string' ? c : null;
          };
          return (
            <Suspense fallback={<Loading />}>
              <LocalGraph app={app} fixed={fixed()} leaf={props.leaf} hub={hub} />
            </Suspense>
          );
        },
      }),
      app.workspace.registerPane({
        id: 'localgraph',
        title: 'Local graph',
        icon: 'local-graph',
        side: 'right',
        order: 40,
        component: () => (
          <Suspense fallback={<Loading />}>
            <LocalGraph app={app} compact hub={hub} />
          </Suspense>
        ),
      }),
      app.workspace.registerPane({
        id: GRAPH_SETTINGS_PANE,
        title: 'Graph settings',
        icon: 'sliders-horizontal',
        side: 'right',
        order: 50,
        component: () => (
          <Suspense fallback={<div />}>
            <GraphSettingsPane app={app} hub={hub} />
          </Suspense>
        ),
      }),
      app.commands.register({
        id: 'graph:open',
        name: 'Graph view: Open graph view',
        icon: 'waypoints',
        run: () => void app.workspace.openView('graph'),
      }),
      app.commands.register({
        id: 'graph:show-settings',
        name: 'Graph view: Show graph settings',
        icon: 'sliders-horizontal',
        run: () => hub.openSettings(),
      }),
      app.commands.register({
        id: 'graph:open-local',
        name: 'Graph view: Open local graph',
        icon: 'local-graph',
        check: (checking) => {
          const file = app.workspace.activeFile();
          if (!file) return false;
          if (!checking) app.workspace.openView('localgraph', { target: 'split-right', state: { center: file } });
          return true;
        },
      }),
    );

    for (const [id, name] of [['apply', 'apply preset...'], ['save', 'save current settings as preset'], ['next', 'next preset'], ['previous', 'previous preset']]) {
      offs.push(app.commands.register({
        id: `graph:preset-${id}`, name: `Graph: ${name}`,
        run: async () => (await import('./presetActions')).runGraphPresetCommand(app, hub, id),
      }));
    }

    return () => {
      for (const off of offs) off();
    };
  },
};

export default graphFeature;
