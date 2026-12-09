import { createEffect, createSignal, For, on, onCleanup, onMount, Show } from 'solid-js';
import type { App } from '@/core/app';
import { openExternalUrl } from '@/core/urls';
import type { Leaf, MenuItem } from '@/ui/api';
import { hideTooltip, showTooltip } from '@/ui/primitives';
import type { DiagramContext } from './context';
import type { LibraryEntry, DiagramReveal } from './protocol';
import { safeLink } from './frame/sanitize';
import { DiagramSession } from './session';
import { DgIcon } from './ui/icons';
import { Inspector } from './ui/Inspector';
import { Library } from './ui/Library';
import { ToolRail, type RailTool } from './ui/ToolRail';
import { ExportDialog } from './ui/ExportDialog';
import { MermaidDialog } from './ui/MermaidDialog';
import { FindBar } from './ui/FindBar';
import { LayersPanel } from './ui/LayersPanel';
import './diagrams.css';

const SHAPE_MIME = 'application/x-tessera-diagram-shape';

export default function DiagramView(props: { app: App; ctx: DiagramContext; leaf: Leaf }) {
  const app = props.app;
  let stage!: HTMLDivElement;
  let session!: DiagramSession;
  const [ready, setReady] = createSignal<DiagramSession | null>(null);
  const [library, setLibrary] = createSignal(false);
  const [inspector, setInspector] = createSignal(app.settings.data('diagrams:inspector', true));
  const [find, setFind] = createSignal(false);
  const [layers, setLayers] = createSignal(false);
  const [minimap, setMinimap] = createSignal(app.settings.data('diagrams:minimap', false));
  const [exporting, setExporting] = createSignal(false);
  const [mermaid, setMermaid] = createSignal(false);
  const [dragging, setDragging] = createSignal(false);

  let root!: HTMLDivElement;
  /** How far the floating panels reach into the canvas, measured, so fitting centers in the rest. */
  const measureInsets = () => {
    const box = stage.getBoundingClientRect();
    const edge = (sel: string, side: 'left' | 'right') => {
      const el = root.querySelector<HTMLElement>(sel);
      if (!el) return 0;
      const r = el.getBoundingClientRect();
      return side === 'left' ? Math.max(0, r.right - box.left) : Math.max(0, box.right - r.left);
    };
    return {
      left: Math.max(edge('.dg-rail', 'left'), edge('.dg-library', 'left')) || 72,
      right: edge('.dg-inspector', 'right') || (inspector() ? 290 : 0),
      top: 64,
      bottom: 64,
    };
  };

  onMount(() => {
    session = new DiagramSession(app, props.leaf.viewState().file ?? '', stage);
    session.insets = { left: 72, right: inspector() ? 290 : 0, top: 64, bottom: 64 };
    props.ctx.sessions.set(props.leaf.id, session);
    // Tests and devtools reach the session through the stage element.
    (stage as HTMLElement & { dgSession?: DiagramSession }).dgSession = session;
    props.ctx.ui.set(props.leaf.id, {
      toggleLibrary: (v) => setLibrary(v ?? !library()),
      toggleFind: (v) => setFind(v ?? !find()),
      toggleLayers: (v) => setLayers(v ?? !layers()),
      toggleMinimap: (v) => setMinimapPersist(v ?? !minimap()),
      toggleInspector: (v) => setInspectorPersist(v ?? !inspector()),
      openExport: () => setExporting(true),
      openMermaid: () => setMermaid(true),
    });
    session.onContextMenu = (x, y, target) => app.ui.menu(contextMenu(target), { x, y });
    session.onLink = (href, newTab) => followLink(href, newTab);
    setReady(session);
    void session.start();
    // The theme can change while the tab is open (scheme, skin, accent).
    const mo = new MutationObserver(() => session.applyTheme());
    mo.observe(document.body, { attributes: true, attributeFilter: ['class', 'style', 'data-skin'] });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-skin'] });
    onCleanup(() => mo.disconnect());
  });

  // A backlink to a shape opens the diagram with `state.reveal`; each click carries a new `at`.
  createEffect(
    on([() => props.leaf.viewState().state?.reveal as DiagramReveal | undefined, () => ready()?.loaded()], ([rv, loaded]) => {
      const s = ready();
      if (!rv || !loaded || !s) return;
      void s.engine.call('reveal', rv.cellId, { id: rv.pageId, index: rv.pageIndex }).then((r) => {
        if (r.status === 'missing') app.ui.notice('The linked shape is no longer in this diagram');
        else if (r.status === 'collapsed') app.ui.notice(`Inside the collapsed group ${r.group}`);
        else if (r.status === 'hidden-layer') app.ui.notice(`On the hidden layer ${r.layer}`);
      });
    }),
  );

  onCleanup(() => {
    props.ctx.sessions.delete(props.leaf.id);
    props.ctx.ui.delete(props.leaf.id);
    session?.dispose();
  });

  const setMinimapPersist = (v: boolean) => {
    setMinimap(v);
    app.settings.setData('diagrams:minimap', v);
  };
  const setInspectorPersist = (v: boolean) => {
    setInspector(v);
    app.settings.setData('diagrams:inspector', v);
  };

  createEffect(on([ready, inspector, library, () => ready()?.loaded()], ([s, , , loaded]) => {
    if (!s || !loaded) return;
    queueMicrotask(() => {
      s.insets = measureInsets();
      root.style.setProperty('--dg-inset-l', `${s.insets.left}px`);
      root.style.setProperty('--dg-inset-r', `${s.insets.right}px`);
      void s.engine.call('setInsets', s.insets).catch(() => {});
    });
  }));

  createEffect(on([ready, minimap], ([s, on]) => {
    if (s) void s.engine.call('minimap', on ? 180 : 0, on ? 120 : 0).catch(() => {});
  }));

  // Every tool and panel action hands keyboard focus back to the canvas afterwards.
  const call = <M extends Parameters<DiagramSession['engine']['call']>[0]>(method: M, ...args: unknown[]) =>
    (session.engine.call as (m: string, ...a: unknown[]) => Promise<unknown>)(method, ...args)
      .then((v) => {
        if (method !== 'zoom' && !document.activeElement?.closest('.dg-panel, .dg-find, .dg-modal')) session.engine.focus();
        return v;
      })
      .catch((err: Error) => app.ui.notice(err.message, { kind: 'error' }));
  const action = (name: string) => void call('action', name);
  const tool = (t: string) => void call('setTool', t);

  function followLink(raw: string, newTab: boolean): void {
    // The frame is untrusted: the link is checked again here, and engine page links stay in the frame.
    const href = safeLink(raw);
    if (!href || href.startsWith('data:')) return;
    const wiki = /^\[\[([^\]]+)\]\]$/.exec(href);
    const target = wiki ? wiki[1].split('|')[0] : href;
    if (/^https?:|^mailto:/i.test(target)) {
      openExternalUrl(target);
      return;
    }
    void app.workspace.openLink(target, session.path, { target: newTab ? 'tab' : 'current', origin: 'link' });
  }

  function contextMenu(target: string): MenuItem[] {
    const sel = session.selection();
    if (target === 'canvas' || !sel.count) {
      return [
        { label: 'Paste', icon: 'clipboard-paste', onClick: () => action('paste') },
        { label: 'Select all', icon: 'text-select', onClick: () => action('selectAll') },
        { type: 'separator' },
        { label: 'Insert text', icon: 'type', onClick: () => void call('insertText', null) },
        { label: 'Open shape library', icon: 'shapes', onClick: () => setLibrary(true) },
        { type: 'separator' },
        { label: 'Fit to view', icon: 'maximize-2', onClick: () => void call('zoom', 'fit') },
        { label: 'Edit diagram source', icon: 'code', onClick: () => action('editDiagram') },
      ] as MenuItem[];
    }
    const items: MenuItem[] = [
      { label: 'Edit label', icon: 'pencil', onClick: () => void call('editLabel') },
      { label: 'Cut', icon: 'scissors', onClick: () => action('cut') },
      { label: 'Copy', icon: 'copy', onClick: () => action('copy') },
      { label: 'Duplicate', icon: 'copy', onClick: () => action('duplicate') },
      { type: 'separator' },
      { label: 'Copy style', icon: 'clipboard-copy', onClick: () => void call('copyStyle') },
      { label: 'Paste style', icon: 'clipboard-paste', onClick: () => void call('pasteStyle') },
      { label: 'Format painter', icon: 'wand-2', onClick: () => void call('formatPainter', true) },
      { type: 'separator' },
      { label: 'Bring to front', icon: 'arrow-up', onClick: () => action('toFront') },
      { label: 'Send to back', icon: 'arrow-down', onClick: () => action('toBack') },
    ];
    if (sel.count > 1) items.push({ label: 'Group', icon: 'layout-grid', onClick: () => action('group') });
    if (sel.containers) items.push({ label: 'Ungroup', icon: 'grid-2x2', onClick: () => action('ungroup') });
    items.push(
      { label: sel.locked ? 'Unlock' : 'Lock', icon: sel.locked ? 'lock' : 'lock', onClick: () => action('lockUnlock') },
      { label: 'Edit link', icon: 'link', onClick: () => setInspectorPersist(true) },
      { label: 'Edit style source', icon: 'code', onClick: () => action('editStyle') },
      { type: 'separator' },
      { label: 'Delete', icon: 'trash-2', danger: true, onClick: () => action('delete') },
    );
    return items;
  }

  const rail = (): RailTool[] => {
    const s = ready();
    return [
      { id: 'select', label: 'Select', icon: 'select', command: 'diagrams:select-tool', run: () => tool('select'), active: () => s?.tool() === 'select' },
      { id: 'pan', label: 'Hand', icon: 'pan', command: 'diagrams:hand-tool', run: () => tool('pan'), active: () => s?.tool() === 'pan' },
      { id: 'shapes', label: 'Shapes', icon: 'library', command: 'diagrams:toggle-library', run: () => setLibrary(!library()), active: () => library() },
      { id: 'rect', label: 'Rectangle', icon: 'rect', command: 'diagrams:insert-rectangle', run: () => void call('insert', BASIC.rect, null) },
      { id: 'ellipse', label: 'Ellipse', icon: 'ellipse', command: 'diagrams:insert-ellipse', run: () => void call('insert', BASIC.ellipse, null) },
      { id: 'text', label: 'Text', icon: 'text', command: 'diagrams:insert-text', run: () => void call('insertText', null) },
      { id: 'note', label: 'Note', icon: 'note', command: 'diagrams:insert-note', run: () => void call('insert', BASIC.note, null) },
      { id: 'container', label: 'Container', icon: 'container', command: 'diagrams:insert-container', run: () => void call('insert', BASIC.container, null) },
      { id: 'table', label: 'Table', icon: 'table', command: 'diagrams:insert-table', run: () => void call('insertTable', 3, 3, null) },
      { id: 'painter', label: 'Format painter', icon: 'painter', command: 'diagrams:format-painter', run: () => void call('formatPainter', !s?.painter()), active: () => !!s?.painter() },
    ];
  };

  const onDrop = (e: DragEvent) => {
    setDragging(false);
    const raw = e.dataTransfer?.getData(SHAPE_MIME);
    if (!raw) return;
    e.preventDefault();
    const r = stage.getBoundingClientRect();
    void call('insert', JSON.parse(raw) as LibraryEntry, { x: e.clientX - r.left, y: e.clientY - r.top });
  };
  const watchDrag = (e: DragEvent) => {
    if (e.dataTransfer?.types.includes(SHAPE_MIME)) setDragging(true);
  };
  onMount(() => {
    document.addEventListener('dragstart', watchDrag, true);
    const end = () => setDragging(false);
    document.addEventListener('dragend', end, true);
    onCleanup(() => {
      document.removeEventListener('dragstart', watchDrag, true);
      document.removeEventListener('dragend', end, true);
    });
  });

  const zoomLabel = () => `${Math.round((ready()?.scale() ?? 1) * 100)}%`;
  const zoomMenu = (e: MouseEvent) =>
    app.ui.menu(
      [
        { label: 'Zoom to fit', icon: 'maximize-2', onClick: () => void call('zoom', 'fit') },
        { label: 'Zoom to selection', icon: 'locate-fixed', disabled: !session.selection().count, onClick: () => void call('zoom', 'selection') },
        { type: 'separator' },
        ...[50, 100, 200].map((p) => ({ label: `${p}%`, onClick: () => void call('zoom', 'set', p / 100) })),
      ] as MenuItem[],
      e,
    );
  const moreMenu = (e: MouseEvent) =>
    app.ui.menu(
      [
        { label: 'Find', icon: 'search', onClick: () => setFind(true) },
        { label: 'Layers', icon: 'layers', checked: layers(), onClick: () => setLayers(!layers()) },
        { label: 'Minimap', icon: 'map', checked: minimap(), onClick: () => setMinimapPersist(!minimap()) },
        { label: 'Style panel', icon: 'panel-right', checked: inspector(), onClick: () => setInspectorPersist(!inspector()) },
        { type: 'separator' },
        { label: 'Export', icon: 'download', onClick: () => setExporting(true) },
        { label: 'Copy as Mermaid', icon: 'code', onClick: () => setMermaid(true) },
        { label: 'Edit diagram source', icon: 'code', onClick: () => action('editDiagram') },
        { type: 'separator' },
        { label: 'Import Visio, Gliffy or Lucidchart file…', icon: 'file-up', onClick: () => app.commands.execute('diagrams:import-foreign') },
        { label: 'Insert from Mermaid…', icon: 'code', onClick: () => app.commands.execute('diagrams:insert-mermaid') },
        { label: 'Arrange layout…', icon: 'layout-grid', onClick: () => app.commands.execute('diagrams:arrange-layout') },
        { label: 'Route around shapes', icon: 'route', onClick: () => app.commands.execute('diagrams:route-around') },
        { label: 'Tidy connectors', icon: 'workflow', onClick: () => app.commands.execute('diagrams:tidy-connectors') },
        { type: 'separator' },
        { label: 'Grid', icon: 'grid-2x2', onClick: () => action('grid') },
        { label: 'Page view', icon: 'file', onClick: () => action('pageView') },
        { label: 'Background', icon: 'palette', onClick: () => action('editPage') },
      ] as MenuItem[],
      e,
    );

  return (
    <div
      ref={root}
      class="dg-root"
      classList={{ 'is-mobile': app.workspace.isMobile() }}
      data-leaf={props.leaf.id}
      onPointerOver={(e) => {
        const el = (e.target as Element).closest<HTMLElement>('[data-tip]');
        if (el) showTooltip(el, el.dataset.tip!, e);
      }}
      onPointerOut={(e) => {
        if ((e.target as Element).closest('[data-tip]')) hideTooltip();
      }}
    >
      <div class="dg-stage" ref={stage} />
      <Show when={dragging()}>
        <div class="dg-drop" onDragOver={(e) => e.preventDefault()} onDragLeave={() => setDragging(false)} onDrop={onDrop} />
      </Show>
      <Show when={ready()}>
        {(s) => (
          <>
            <Show when={!s().loaded() && !s().error()}>
              <div class="dg-loading" aria-live="polite">
                <DgIcon name="diagram" size={28} />
                <span>Opening diagram</span>
              </div>
            </Show>
            <Show when={s().error()}>
              <div class="dg-error" role="alert">
                <DgIcon name="diagram" size={28} />
                <p>{s().error()}</p>
                <p class="dg-hint">The file was not changed.</p>
              </div>
            </Show>
            <Show when={s().loaded()}>
              <ToolRail app={app} session={s()} tools={rail()} groups={[2, 3, 9]} />
              <Show when={s().empty() && !s().editing()}>
                <EmptyState app={app} onShape={() => void call('insert', BASIC.rect, null)} onLibrary={() => setLibrary(true)} />
              </Show>
              <div class="dg-top dg-float" role="toolbar" aria-label="Diagram">
                <button type="button" class="dg-icon-btn" aria-label="Undo" data-tip="Undo" disabled={!s().history().undo} onClick={() => action('undo')}>
                  <DgIcon name="undo" size={17} />
                </button>
                <button type="button" class="dg-icon-btn" aria-label="Redo" data-tip="Redo" disabled={!s().history().redo} onClick={() => action('redo')}>
                  <DgIcon name="redo" size={17} />
                </button>
                <span class="dg-top-sep" />
                <button type="button" class="dg-icon-btn" classList={{ 'is-active': find() }} aria-label="Find" data-tip="Find" onClick={() => setFind(!find())}>
                  <DgIcon name="find" size={17} />
                </button>
                <button type="button" class="dg-icon-btn" classList={{ 'is-active': layers() }} aria-label="Layers" data-tip="Layers" onClick={() => setLayers(!layers())}>
                  <DgIcon name="layers" size={17} />
                </button>
                <button type="button" class="dg-icon-btn" classList={{ 'is-active': inspector() }} aria-label="Style panel" data-tip="Style" onClick={() => setInspectorPersist(!inspector())}>
                  <DgIcon name="sparkle" size={17} />
                </button>
                <button type="button" class="dg-icon-btn" aria-label="Export" data-tip="Export" onClick={() => setExporting(true)}>
                  <DgIcon name="export" size={17} />
                </button>
                <button type="button" class="dg-icon-btn" aria-label="More" data-tip="More" onClick={moreMenu}>
                  <DgIcon name="more" size={17} />
                </button>
              </div>
              <Show when={library()}>
                <Library app={app} session={s()} onClose={() => setLibrary(false)} />
              </Show>
              <Show when={inspector()}>
                <Inspector app={app} session={s()} onClose={() => setInspectorPersist(false)} />
              </Show>
              <Show when={find()}>
                <FindBar session={s()} onClose={() => setFind(false)} />
              </Show>
              <Show when={layers()}>
                <LayersPanel app={app} session={s()} onClose={() => setLayers(false)} />
              </Show>
              <Show when={exporting()}>
                <ExportDialog app={app} session={s()} onClose={() => setExporting(false)} />
              </Show>
              <Show when={mermaid()}>
                <MermaidDialog app={app} session={s()} onClose={() => setMermaid(false)} />
              </Show>
              <PageStrip app={app} session={s()} />
              <div class="dg-zoom dg-float" role="toolbar" aria-label="Zoom">
                <button type="button" class="dg-icon-btn" aria-label="Zoom out" data-tip="Zoom out" onClick={() => void call('zoom', 'out')}>
                  <DgIcon name="minus" size={16} />
                </button>
                <button type="button" class="dg-zoom-label" aria-label="Zoom options" onClick={zoomMenu}>
                  {zoomLabel()}
                </button>
                <button type="button" class="dg-icon-btn" aria-label="Zoom in" data-tip="Zoom in" onClick={() => void call('zoom', 'in')}>
                  <DgIcon name="plus" size={16} />
                </button>
                <button type="button" class="dg-icon-btn" aria-label="Zoom to fit" data-tip="Fit" onClick={() => void call('zoom', 'fit')}>
                  <DgIcon name="fit" size={16} />
                </button>
                <button type="button" class="dg-icon-btn" classList={{ 'is-active': minimap() }} aria-label="Minimap" data-tip="Minimap" onClick={() => setMinimapPersist(!minimap())}>
                  <DgIcon name="minimap" size={16} />
                </button>
              </div>
            </Show>
          </>
        )}
      </Show>
    </div>
  );
}

/** Shown on an empty page: the three quickest ways to start, each with its key. */
function EmptyState(props: { app: App; onShape: () => void; onLibrary: () => void }) {
  const key = (id: string) => props.app.commands.keyLabel(id);
  return (
    <div class="dg-empty" role="note" aria-label="Getting started">
      <p class="dg-empty-title">Start your diagram</p>
      <div class="dg-empty-steps">
        <button type="button" class="dg-empty-step is-primary" onClick={() => props.onShape()}>
          <span class="dg-empty-glyph"><DgIcon name="rect" size={22} /></span>
          <span class="dg-empty-name">Add a shape</span>
          <span class="dg-empty-how">Press <kbd>{key('diagrams:insert-rectangle') || 'R'}</kbd> for a box, <kbd>{key('diagrams:insert-ellipse') || 'O'}</kbd> for a circle or <kbd>{key('diagrams:insert-text') || 'T'}</kbd> for text</span>
        </button>
        <div class="dg-empty-step" aria-disabled="true">
          <span class="dg-empty-glyph"><DgIcon name="hover" size={22} /></span>
          <span class="dg-empty-name">Then grow it</span>
          <span class="dg-empty-how">Hover the shape and click one of its arrows to add a connected copy</span>
        </div>
        <button type="button" class="dg-empty-step" onClick={() => props.onLibrary()}>
          <span class="dg-empty-glyph"><DgIcon name="library" size={22} /></span>
          <span class="dg-empty-name">Browse shapes</span>
          <span class="dg-empty-how">Search a thousand shapes with <kbd>{key('diagrams:toggle-library') || 'Shift Mod K'}</kbd>, then drag one in</span>
        </button>
      </div>
    </div>
  );
}

function PageStrip(props: { app: App; session: DiagramSession }) {
  const s = props.session;
  const call = (op: 'select' | 'add' | 'rename' | 'remove' | 'duplicate' | 'move', i: number, v?: string | number) => void s.engine.call('page', op, i, v);
  const rename = async (i: number) => {
    const name = await props.app.ui.prompt({ title: 'Rename page', value: s.pages().list[i]?.name ?? '' });
    if (name?.trim()) call('rename', i, name.trim());
  };
  const menu = (e: MouseEvent, i: number) => {
    e.preventDefault();
    const n = s.pages().list.length;
    props.app.ui.menu(
      [
        { label: 'Rename', icon: 'pencil', onClick: () => void rename(i) },
        { label: 'Duplicate', icon: 'copy', onClick: () => call('duplicate', i) },
        { label: 'Move left', icon: 'arrow-left', disabled: i === 0, onClick: () => call('move', i, i - 1) },
        { label: 'Move right', icon: 'arrow-right', disabled: i === n - 1, onClick: () => call('move', i, i + 1) },
        { type: 'separator' },
        { label: 'Delete page', icon: 'trash-2', danger: true, disabled: n < 2, onClick: () => call('remove', i) },
      ] as MenuItem[],
      e,
    );
  };
  return (
    <div class="dg-pages dg-float" role="tablist" aria-label="Pages">
      <For each={s.pages().list}>
        {(p, i) => (
          <button
            type="button"
            role="tab"
            class="dg-page"
            aria-selected={i() === s.pages().current}
            onClick={() => call('select', i())}
            onDblClick={() => void rename(i())}
            onContextMenu={(e) => menu(e, i())}
          >
            {p.name}
          </button>
        )}
      </For>
      <button type="button" class="dg-icon-btn" aria-label="Add page" data-tip="Add page" onClick={() => call('add', s.pages().list.length)}>
        <DgIcon name="plus" size={15} />
      </button>
    </div>
  );
}

const vertex = (id: string, title: string, style: string, w: number, h: number, value = ''): LibraryEntry => ({
  id: `tessera:${id}`,
  title,
  tags: '',
  width: w,
  height: h,
  xml: `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="2" value="${value}" style="${style}" vertex="1" parent="1"><mxGeometry width="${w}" height="${h}" as="geometry"/></mxCell></root></mxGraphModel>`,
});

const BASIC = {
  rect: vertex('rect', 'Rectangle', 'rounded=1;whiteSpace=wrap;html=1;', 140, 64),
  ellipse: vertex('ellipse', 'Ellipse', 'ellipse;whiteSpace=wrap;html=1;', 120, 72),
  note: vertex('note', 'Note', 'shape=note;whiteSpace=wrap;html=1;backgroundOutline=1;size=14;fillColor=#fbf2d2;strokeColor=#b38a00;align=left;spacingLeft=10;verticalAlign=top;spacingTop=6;', 160, 110),
  container: vertex('container', 'Container', 'swimlane;whiteSpace=wrap;html=1;rounded=1;arcSize=6;startSize=28;container=1;collapsible=0;', 280, 200, 'Group'),
};

export { BASIC };
