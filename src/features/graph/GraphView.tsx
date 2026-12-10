import { batch, createEffect, createMemo, createSignal, on, onCleanup, onMount, Show } from 'solid-js';
import { createStore, reconcile, unwrap } from 'solid-js/store';
import type { App } from '@/core/app';
import { isDiagramPath } from '@/core/metadata/sourceFormat';
import { watchLayout } from '@/core/skin/layout';
import type { Leaf, MenuItem, ViewProps } from '@/ui/api';
import { Icon } from '@/ui/Icon';
import { hideTooltip, showTooltip } from '@/ui/primitives/Tooltip';
import { GraphController, type GroupColoring } from './controller';
import { assignGroups, QueryRunner, sourceFromApp } from './data';
import { buildGraph, linkTypeCounts, localGraph, NodeKind, type GraphModel } from './model';
import { GraphSettingsHub } from './settingsHub';
import { DEFAULT_LOCAL_OPTIONS, loadOptions, saveOptions, type LocalGraphOptions } from './settings';
import { graphPresets, presetActions } from './presetActions';
import { builtinGraphPresets, parseGraphOptions, parseGraphTabSnapshot, presetModified, type GraphLayout, type GraphPreset, type GraphSnapshot } from './presets';
import './graph.css';

export interface GraphSurfaceProps {
  app: App;
  mode: 'global' | 'local';
  /** Local graph center; ignored in global mode. */
  center?: () => string | null;
  /** Smaller chrome for the sidebar pane. */
  compact?: boolean;
  /** Tab that hosts this surface; the settings pane follows it while it is active. */
  leaf?: Leaf;
  /** Connects the surface to the settings pane. Without it the surface has no settings UI. */
  hub?: GraphSettingsHub;
}

const fmt = new Intl.NumberFormat();

/** A full graph surface: canvases, a settings button, fit control and status line. Settings live in the sidebar pane. */
export function GraphSurface(props: GraphSurfaceProps) {
  const app = props.app;
  const local = props.mode === 'local';
  const scope = local ? 'local' : 'global';
  const graphCenter = local ? createMemo(() => props.center?.() ?? null) : () => null;
  const [opts, setOpts] = createStore<LocalGraphOptions>(local ? loadOptions(app, 'local') : ({ ...DEFAULT_LOCAL_OPTIONS, ...loadOptions(app, 'global') } as LocalGraphOptions));
  const store = props.hub ? graphPresets(app, props.hub) : null;
  const tabState = props.leaf?.viewState?.().state?.graphPreset;
  let restored: (GraphSnapshot & { id?: string }) | null = null;
  try {
    if (tabState) restored = { ...parseGraphTabSnapshot(tabState, scope), id: typeof (tabState as { id?: unknown }).id === 'string' ? (tabState as { id: string }).id : undefined };
  } catch { /* Invalid workspace data falls back to the vault settings. */ }
  if (restored) setOpts(reconcile(restored.options));
  const [presetId, setPresetId] = createSignal<string | null>(restored?.id ?? null, { equals: false });
  const [includeLayout, setIncludeLayout] = createSignal(restored?.includeLayout ?? false);
  const [savedLayout, setSavedLayout] = createSignal<GraphLayout | undefined>(restored?.layout);
  const [initialized, setInitialized] = createSignal(!store);
  let pendingLayout = restored?.layout;
  let changed = false;
  let disposed = false;
  const encodedPins = new WeakMap<GraphLayout['pins'], string>();
  const persistTab = () => {
    if (!props.leaf?.patchState) return;
    const layout = savedLayout();
    // Workspace saves clone each tab; JSON avoids repeatedly cloning thousands of pin objects.
    if (layout && !encodedPins.has(layout.pins)) encodedPins.set(layout.pins, JSON.stringify(layout.pins));
    props.leaf.patchState({ graphPreset: { id: presetId(), options: structuredClone(unwrap(opts)), includeLayout: includeLayout(), layout: layout ? { camera: layout.camera, pins: encodedPins.get(layout.pins) } : undefined } });
  };
  const layoutChanged = () => {
    if (disposed || !initialized()) return;
    setSavedLayout(controller.captureLayout());
    persistTab();
  };
  const [counts, setCounts] = createSignal({ nodes: 0, links: 0 });
  const [ready, setReady] = createSignal(false);
  const [settling, setSettling] = createSignal(false);
  const [searchError, setSearchError] = createSignal<string | null>(null);
  const [linkTypes, setLinkTypes] = createSignal<{ name: string; count: number }[]>([], { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) });
  const runner = new QueryRunner(app);
  let model: GraphModel | null = null;
  const models = new Map<string, { model: GraphModel; groups: GroupColoring | null; error: string | null }>();
  let full: { key: string; model: GraphModel } | null = null;
  let host!: HTMLDivElement;

  const isMod = (e: MouseEvent) => (app.platform.isApple ? e.metaKey : e.ctrlKey);

  const openNode = (i: number, target: 'current' | 'tab' | 'split-right') => {
    const m = model;
    if (!m) return;
    const id = m.ids[i];
    const kind = m.kinds[i];
    if (kind === NodeKind.Tag) {
      set('search', `tag:${m.labels[i]}`);
      return;
    }
    // A plain click follows the "open links in" setting, like a link in a note.
    if (kind === NodeKind.Unresolved) void app.workspace.openLink(m.labels[i], '', { target, origin: 'link' });
    else void app.workspace.openFile(id, { target, origin: 'link' });
  };

  const controller = new GraphController({
    onOpen: (i, e) => openNode(i, isMod(e) ? 'tab' : 'current'),
    onMenu: (i, at, ev) => {
      const m = model;
      if (!m) return;
      const id = m.ids[i];
      const kind = m.kinds[i];
      const items: MenuItem[] = [];
      if (kind === NodeKind.Tag) {
        items.push({ label: `Show only ${m.labels[i]}`, icon: 'filter', onClick: () => set('search', `tag:${m.labels[i]}`) });
      } else if (kind === NodeKind.Unresolved) {
        items.push({ label: 'Create note', icon: 'file-plus', onClick: () => openNode(i, 'current') });
      } else {
        items.push(
          { label: 'Open', icon: 'file-text', onClick: () => openNode(i, 'current') },
          { label: 'Open in new tab', icon: 'file-plus', onClick: () => openNode(i, 'tab') },
          { label: 'Open to the right', icon: 'split-square-horizontal', onClick: () => openNode(i, 'split-right') },
        );
      }
      items.push(
        { type: 'separator' },
        { label: 'Center on node', icon: 'maximize-2', onClick: () => controller.focusNode(id) },
      );
      if (controller.isPinned(i)) items.push({ label: 'Unpin node', icon: 'pin-off', onClick: () => controller.unpin(i) });
      if (kind !== NodeKind.Tag) items.push({ label: 'Copy name', icon: 'copy', onClick: () => void navigator.clipboard?.writeText(m.labels[i]) });
      app.ui.menu(items, ev ?? at);
    },
    onLayoutChange: layoutChanged,
    onSettledChange: (settled) => { setSettling(!settled); if (settled) layoutChanged(); },
    onMosaicChange: (on) => setMosaic(on),
  });

  // Layout option `graphMosaic`: a Web/Mosaic toggle that settles the global graph into folder patches.
  const [mosaicOption, setMosaicOption] = createSignal(!local);
  const [mosaic, setMosaic] = createSignal(false);
  const chooseMosaic = (on: boolean) => {
    setMosaic(on);
    controller.setMosaic(on);
  };
  if (!local) {
    onCleanup(
      watchLayout('graphMosaic', (v) => {
        setMosaicOption(v === 'on');
        if (v === 'off' && mosaic()) chooseMosaic(false);
      }),
    );
  }

  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  const set = <K extends keyof LocalGraphOptions>(key: K, value: LocalGraphOptions[K]) => {
    setOpts(key as never, (typeof value === 'object' && value !== null ? structuredClone(unwrap(value)) : value) as never);
    changed = true;
    persistTab();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => saveOptions(app, scope, unwrap(opts)), 400);
  };
  const snapshot = (): GraphSnapshot => ({ options: parseGraphOptions(opts, scope), includeLayout: includeLayout(), ...(includeLayout() ? { layout: pendingLayout ?? controller.captureLayout() } : {}) });
  const apply = (preset: GraphPreset) => {
    pendingLayout = preset.includeLayout ? preset.layout : undefined;
    batch(() => {
      setPresetId(preset.id);
      setIncludeLayout(preset.includeLayout);
      if (pendingLayout) setSavedLayout(pendingLayout);
      setOpts(reconcile(structuredClone(preset.options)));
    });
    changed = true;
    persistTab();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => saveOptions(app, scope, unwrap(opts)), 400);
    if (pendingLayout) scheduleRebuild(0);
  };
  const reset = () => apply(builtinGraphPresets(scope)[1]);

  // ---- model building ----
  let buildToken = 0;
  let rebuildTimer: ReturnType<typeof setTimeout> | undefined;
  const scheduleRebuild = (ms: number) => {
    buildToken++;
    clearTimeout(rebuildTimer);
    rebuildTimer = setTimeout(() => void rebuild(), ms);
  };

  const showModel = (next: GraphModel, groups: GroupColoring | null) => {
    model = next;
    if (local) controller.setFocus(graphCenter());
    controller.setModel(next, groups, { cacheKey: local ? undefined : app.vault.cacheName + ':global', layout: pendingLayout });
    pendingLayout = undefined;
    setCounts({ nodes: next.ids.length, links: next.linkCount });
    const typeCounts = linkTypeCounts(next);
    setLinkTypes((next.typeNames ?? []).map((name, i) => ({ name, count: typeCounts[i] })).filter((t) => t.count > 0));
    setReady(true);
  };

  async function rebuild(): Promise<void> {
    const token = ++buildToken;
    const o = structuredClone(unwrap(opts));
    const key = JSON.stringify([o, graphCenter(), app.settings.store.files.excluded]);
    const cached = models.get(key);
    if (cached) {
      models.delete(key);
      models.set(key, cached);
      setSearchError(cached.error);
      showModel(cached.model, cached.groups);
      return;
    }
    const q = o.search.trim();
    let error: string | null = null;
    try {
      error = q && app.search ? app.search.validate(q) : null;
    } catch {
      error = null;
    }
    setSearchError(error);
    const match = q && !error ? await runner.matcher(q) : null;
    if (token !== buildToken) return;
    const filter = { showTags: o.showTags, showAttachments: o.showAttachments, showCanvases: o.showCanvases !== false, showDiagrams: o.showDiagrams !== false, existingOnly: o.existingOnly, showOrphans: local ? true : o.showOrphans, excluded: app.settings.store.files.excluded, match };
    let next: GraphModel;
    if (local) {
      const key = JSON.stringify([filter.showTags, filter.showAttachments, filter.showCanvases, filter.showDiagrams, filter.existingOnly, q, filter.excluded]);
      if (!full || full.key !== key) full = { key, model: buildGraph(sourceFromApp(app), filter) };
      const center = graphCenter();
      next = (center && localGraph(full.model, center, { depth: o.depth, incoming: o.incoming, outgoing: o.outgoing, neighborLinks: o.neighborLinks })) || emptyModel(center, app, filter.showDiagrams);
    } else {
      next = buildGraph(sourceFromApp(app), filter);
    }
    const groups = await assignGroups(next, o.groups, runner);
    if (token !== buildToken) return;
    models.set(key, { model: next, groups, error });
    if (models.size > 2) models.delete(models.keys().next().value!);
    showModel(next, groups);
  }

  // Data-affecting options rebuild the model; display and force options do not.
  createEffect(
    on(
      () => [opts.search, opts.showTags, opts.showAttachments, opts.showCanvases, opts.showDiagrams, opts.existingOnly, opts.showOrphans, opts.depth, opts.incoming, opts.outgoing, opts.neighborLinks, JSON.stringify(opts.groups), graphCenter(), initialized()],
      () => { if (initialized()) scheduleRebuild(ready() ? 30 : 0); },
    ),
  );
  // Display and force changes reach the controller at most once per animation frame, so dragging a
  // slider sends one worker message per frame. The first run applies synchronously.
  let pendingDisplay = false;
  let pendingForces = false;
  let flushRaf = 0;
  const flush = () => {
    flushRaf = 0;
    const o = unwrap(opts);
    if (pendingDisplay) controller.setDisplay({ arrows: o.showArrows, textFade: o.textFade, nodeSize: o.nodeSize, linkThickness: o.linkThickness });
    if (pendingForces) controller.setForces({ center: o.centerForce, repel: o.repelForce, linkStrength: o.linkForce, linkDistance: o.linkDistance });
    pendingDisplay = pendingForces = false;
  };
  const queue = (first: boolean) => {
    if (first) return flush();
    if (!flushRaf) flushRaf = requestAnimationFrame(flush);
  };
  let firstDisplay = true;
  createEffect(() => {
    controller.pinOnDrag = opts.pinDragged;
  });
  // Hiding a link type only recolors, so it skips the rebuild and leaves the layout alone.
  createEffect(() => controller.setHiddenLinkTypes([...opts.hiddenLinkTypes]));
  // The active note gets a ring in the global graph; the local graph marks its center instead.
  let lastNote: string | null = null;
  if (!local) {
    createEffect(() => {
      const file = app.workspace.activeFile();
      if (file) lastNote = file;
      controller.setSelected(file);
      // While the graph tab has focus no file is active; square and ring styles still mark the last one.
      controller.setActive(lastNote ?? app.workspace.recentFiles?.()[0] ?? null);
    });
  }
  createEffect(() => {
    void [opts.showArrows, opts.textFade, opts.nodeSize, opts.linkThickness];
    pendingDisplay = true;
    queue(firstDisplay);
    firstDisplay = false;
  });
  let firstForces = true;
  createEffect(() => {
    void [opts.centerForce, opts.repelForce, opts.linkForce, opts.linkDistance];
    pendingForces = true;
    queue(firstForces);
    firstForces = false;
  });

  const invalidate = () => {
    runner.invalidate();
    models.clear();
    full = null;
    scheduleRebuild(400);
  };
  let hadTitles = false;
  createEffect(() => {
    const titles = app.titles?.get();
    if (!titles && !hadTitles) return;
    hadTitles = !!titles;
    titles?.version();
    full = null;
    scheduleRebuild(400);
  });
  const offs = [
    app.metadata.on('resolved', invalidate),
    app.vault.on('create', (e) => !e.isFolder && invalidate()),
    app.vault.on('delete', invalidate),
    app.vault.on('rename', invalidate),
  ];

  const handle = {
    id: props.leaf?.id ?? 'sidebar-local-graph',
    mode: props.mode,
    label: () => {
      if (!local) return 'Graph view';
      const c = graphCenter();
      return c ? `Local graph of ${app.titles?.get()?.displayTitle(c) ?? c.replace(/^.*\//, '').replace(/\.(md|markdown)$/i, '')}` : 'Local graph';
    },
    opts,
    set,
    reset,
    preset: {
      id: presetId, includeLayout,
      setIncludeLayout: (value: boolean) => { setIncludeLayout(value); changed = true; persistTab(); },
      snapshot,
      modified: (preset: GraphPreset) => presetModified(preset, { options: opts, includeLayout: includeLayout(), layout: savedLayout() }),
      apply,
      select: (id: string | null) => { setPresetId(id); persistTab(); },
    },
    animate: () => controller.playTimelapse(),
    unpinAll: () => controller.unpin(-1),
    searchError,
    linkTypes,
  };
  const hub = props.hub;
  if (hub) {
    onCleanup(hub.register(handle));
    // A tab activates the pane's target when it takes focus; the sidebar graph does so when pressed.
    createEffect(() => {
      if (props.leaf?.active()) hub.activate(handle.id);
    });
    if (props.leaf) onMount(() => hub.noteGraphOpened());
  }

  if (store) void store.load().catch(() => {}).then(() => {
    if (disposed) return;
    if (!restored && !changed) {
      const preset = store.default(scope);
      if (preset) apply(preset);
    }
    setInitialized(true);
    persistTab();
  });

  onMount(() => {
    host.prepend(controller.el);
    controller.attach();
    (host as unknown as { __graph: GraphController }).__graph = controller;
  });
  onCleanup(() => {
    disposed = true;
    buildToken++;
    models.clear();
    clearTimeout(rebuildTimer);
    clearTimeout(saveTimer);
    cancelAnimationFrame(flushRaf);
    if (changed) saveOptions(app, scope, unwrap(opts));
    for (const off of offs) off();
    controller.dispose();
  });

  return (
    <div ref={host} class="gr-view" classList={{ 'is-local': local, 'is-compact': !!props.compact }} onPointerDown={() => !props.leaf && hub?.activate(handle.id)}>
      <Show when={mosaicOption()}>
        <div class="gr-mosaic-toggle" role="group" aria-label="Graph layout" onPointerDown={(e) => e.stopPropagation()}>
          <button type="button" aria-pressed={!mosaic()} onPointerEnter={(e) => showTooltip(e.currentTarget, 'Notes as a web of links', e)} onPointerLeave={hideTooltip} onClick={() => chooseMosaic(false)}>
            Web
          </button>
          <button type="button" aria-pressed={mosaic()} onPointerEnter={(e) => showTooltip(e.currentTarget, 'Notes as tiles, one patch per folder', e)} onPointerLeave={hideTooltip} onClick={() => chooseMosaic(true)}>
            Mosaic
          </button>
        </div>
      </Show>
      <div class="gr-corner" onPointerDown={(e) => e.stopPropagation()}>
        <Show when={hub}>
          <button type="button" class="gr-corner-btn" aria-label="Graph presets" aria-haspopup="menu" onPointerEnter={(e) => showTooltip(e.currentTarget, 'Graph presets', e)} onPointerLeave={hideTooltip} onClick={(e) => {
            hub!.activate(handle.id);
            const r = e.currentTarget.getBoundingClientRect();
            app.ui.menu(presetActions(app, hub!, handle).menu(), { x: r.left, y: r.bottom });
          }}>
            <Icon name="ellipsis" />
          </button>
          <button type="button" class="gr-corner-btn" aria-label="Graph settings" onClick={() => hub!.openSettings(handle.id)} onContextMenu={(ev) => {
            hub!.activate(handle.id);
            app.ui.menu([{ label: 'Show graph settings', onClick: () => hub!.openSettings(handle.id) }, ...presetActions(app, hub!, handle).menu()], ev);
          }} onPointerEnter={(e) => showTooltip(e.currentTarget, 'Graph settings', e)} onPointerLeave={hideTooltip}>
            <Icon name="sliders-horizontal" size={15} />
          </button>
        </Show>
        <button type="button" class="gr-corner-btn" aria-label="Fit graph" onClick={() => controller.fit(true)} onPointerEnter={(e) => showTooltip(e.currentTarget, 'Fit graph', e)} onPointerLeave={hideTooltip}>
          <Icon name="maximize-2" size={15} />
        </button>
      </div>
      <Show when={ready()}>
        <div class="gr-status" aria-live="polite">
          <span class="gr-stat">{fmt.format(counts().nodes)} {counts().nodes === 1 ? 'node' : 'nodes'}</span>
          <span class="gr-stat-sep"> · </span>
          <span class="gr-stat">{fmt.format(counts().links)} {counts().links === 1 ? 'link' : 'links'}</span>
          <Show when={local}>
            <span class="gr-stat gr-stat-depth">
              <span class="gr-stat-sep"> · </span>depth {opts.depth}
            </span>
          </Show>
          <Show when={settling() && counts().nodes > 1}>
            <span class="gr-settling" title="The layout is still moving">
              <span class="gr-settling-dot" aria-hidden="true" />
              Settling
            </span>
          </Show>
        </div>
      </Show>
      <Show when={ready() && counts().nodes === 0}>
        <div class="gr-empty">
          <Icon name="waypoints" size={28} />
          <p>{local ? 'Open a note to see its connections.' : opts.search ? 'No files match this filter.' : 'Notes and the links between them will appear here.'}</p>
        </div>
      </Show>
    </div>
  );
}

/** A one-node model for a local graph whose center has no links. */
function emptyModel(center: string | null, app: App, showDiagrams: boolean): GraphModel {
  const diagram = center && isDiagramPath(center);
  if (!center || !app.vault.get(center) || (diagram && !showDiagrams)) {
    return { ids: [], labels: [], kinds: new Uint8Array(0), ctimes: new Float64Array(0), links: new Uint32Array(0), linkCount: 0, degree: new Uint32Array(0), index: new Map() };
  }
  const label = app.titles?.get()?.displayTitle(center) ?? center.replace(/^.*\//, '').replace(/\.(md|markdown)$/i, '');
  return {
    ids: [center], labels: [label], kinds: new Uint8Array([diagram ? NodeKind.Diagram : NodeKind.Note]), ctimes: new Float64Array([0]),
    links: new Uint32Array(0), linkCount: 0, degree: new Uint32Array(1), index: new Map([[center, 0]]),
  };
}

export function GlobalGraphView(props: ViewProps & { app: App; hub?: GraphSettingsHub }) {
  return <GraphSurface app={props.app} mode="global" leaf={props.leaf} hub={props.hub} />;
}

/** Local graph that follows the active file, keeping the last one while a non-file view has focus. */
export function LocalGraph(props: { app: App; compact?: boolean; fixed?: string | null; leaf?: Leaf; hub?: GraphSettingsHub }) {
  const [center, setCenter] = createSignal<string | null>(props.fixed ?? props.app.workspace.activeFile());
  createEffect(() => {
    if (props.fixed) return setCenter(props.fixed);
    const f = props.app.workspace.activeFile();
    if (f) setCenter(f);
  });
  return <GraphSurface app={props.app} mode="local" center={center} compact={props.compact} leaf={props.leaf} hub={props.hub} />;
}

export default GraphSurface;
