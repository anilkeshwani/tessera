import { createEffect, createSignal, For, Match, onCleanup, onMount, Show, Switch } from 'solid-js';
import type { App } from '@/core/app';
import { Icon } from '../Icon';
import { IconButton } from '../primitives/controls';
import { hideTooltip, showTooltip } from '../primitives/Tooltip';
import type { Edge, GroupNode, LayoutNode, SplitNode } from '../workspace/layout';
import { EMPTY_VIEW, type LeafImpl } from '../workspace/workspace';
import { leafMenu, wsOf } from './leafMenu';
import { LeafView, ViewHeader } from './LeafView';

export const LEAF_MIME = 'application/x-tessera-leaf';
export const PATHS_MIME = 'application/x-tessera-paths';

/** Recursive renderer for the split tree. */
export function LayoutView(props: { app: App; node: LayoutNode; topLeft?: boolean; topRight?: boolean }) {
  return (
    <Switch>
      <Match when={props.node.kind === 'split' && (props.node as SplitNode)}>
        {(n) => <SplitView app={props.app} node={n()} topLeft={props.topLeft} topRight={props.topRight} />}
      </Match>
      <Match when={props.node.kind === 'group' && (props.node as GroupNode)}>
        {(n) => <TabGroup app={props.app} node={n()} topLeft={props.topLeft} topRight={props.topRight} />}
      </Match>
    </Switch>
  );
}

function SplitView(props: { app: App; node: SplitNode; topLeft?: boolean; topRight?: boolean }) {
  return (
    <div class="ws-split" classList={{ 'is-row': props.node.dir === 'row', 'is-column': props.node.dir === 'column' }}>
      <For each={props.node.children}>
        {(child, i) => (
          <>
            <Show when={i() > 0}>
              <SplitResizer app={props.app} node={props.node} index={i()} />
            </Show>
            <div class="ws-split-child" style={{ flex: `${props.node.sizes[i()] ?? 1} 1 0px` }}>
              <LayoutView
                app={props.app}
                node={child}
                topLeft={props.topLeft && i() === 0}
                topRight={props.topRight && i() === (props.node.dir === 'row' ? props.node.children.length - 1 : 0)}
              />
            </div>
          </>
        )}
      </For>
    </div>
  );
}

/**
 * Drag handle between two split children. While dragging it writes flex-grow straight to the
 * two neighbors once per frame and commits to the layout model on release.
 */
function SplitResizer(props: { app: App; node: SplitNode; index: number }) {
  let el!: HTMLDivElement;
  const onDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const row = props.node.dir === 'row';
    const prev = el.previousElementSibling as HTMLElement;
    const next = el.nextElementSibling as HTMLElement;
    const container = el.parentElement!;
    const total = row ? container.clientWidth : container.clientHeight;
    const sizes = [...props.node.sizes];
    const i = props.index;
    const pair = sizes[i - 1] + sizes[i];
    const start = row ? e.clientX : e.clientY;
    const min = 120 / total;
    let pending: number | null = null;
    let raf = 0;
    el.setPointerCapture(e.pointerId);
    el.classList.add('is-dragging');
    document.body.classList.add(row ? 'is-resizing-col' : 'is-resizing-row');
    const apply = () => {
      raf = 0;
      if (pending === null) return;
      const a = Math.max(min, Math.min(pair - min, sizes[i - 1] + pending / total));
      prev.style.flexGrow = String(a);
      next.style.flexGrow = String(pair - a);
    };
    const move = (ev: PointerEvent) => {
      pending = (row ? ev.clientX : ev.clientY) - start;
      if (!raf) raf = requestAnimationFrame(apply);
    };
    const up = () => {
      cancelAnimationFrame(raf);
      apply();
      el.classList.remove('is-dragging');
      document.body.classList.remove('is-resizing-col', 'is-resizing-row');
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      if (pending !== null) {
        const a = Number(prev.style.flexGrow);
        const next2 = [...sizes];
        next2[i - 1] = a;
        next2[i] = pair - a;
        wsOf(props.app).resizeSplit(props.node.id, next2);
      }
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };
  const reset = () => {
    const s = [...props.node.sizes];
    const pair = s[props.index - 1] + s[props.index];
    s[props.index - 1] = s[props.index] = pair / 2;
    wsOf(props.app).resizeSplit(props.node.id, s);
  };
  return <div ref={el} class="ws-resizer" classList={{ 'is-col': props.node.dir === 'row', 'is-row': props.node.dir === 'column' }} onPointerDown={onDown} onDblClick={reset} role="separator" />;
}

function dropEdge(e: DragEvent, el: HTMLElement): Edge | 'center' {
  const r = el.getBoundingClientRect();
  const x = (e.clientX - r.left) / r.width;
  const y = (e.clientY - r.top) / r.height;
  const d = Math.min(x, 1 - x, y, 1 - y);
  if (d > 0.22) return 'center';
  if (d === x) return 'left';
  if (d === 1 - x) return 'right';
  if (d === y) return 'top';
  return 'bottom';
}

function hasType(e: DragEvent, t: string): boolean {
  return !!e.dataTransfer && [...e.dataTransfer.types].includes(t);
}

export function TabGroup(props: { app: App; node: GroupNode; topLeft?: boolean; topRight?: boolean }) {
  const app = props.app;
  const ws = wsOf(app);
  const leaves = () => ws.groupLeaves(props.node.id);
  const activeLeaf = () => (props.node.active ? ws.getLeaf(props.node.active) ?? null : null);
  const isActiveGroup = () => ws.activeGroup() === props.node.id;
  const [zone, setZone] = createSignal<Edge | 'center' | null>(null);
  const [insertAt, setInsertAt] = createSignal<number | null>(null);
  const [overflow, setOverflow] = createSignal(false);
  let strip!: HTMLDivElement;
  let tabsEl!: HTMLDivElement;
  let body!: HTMLDivElement;

  // The tab list button appears only while the tabs scroll; measured on resize and when tabs come or go.
  // A narrower strip also scrolls the active tab back into view, clear of the edge fades.
  const measure = () => {
    if (!tabsEl) return;
    setOverflow(tabsEl.scrollWidth > tabsEl.clientWidth + 1);
    const a = tabsEl.querySelector<HTMLElement>('.ws-tab.is-active');
    if (!a) return;
    const pad = 24;
    const left = a.offsetLeft;
    const right = left + a.offsetWidth;
    if (left - pad < tabsEl.scrollLeft) tabsEl.scrollLeft = left - pad;
    else if (right + pad > tabsEl.scrollLeft + tabsEl.clientWidth) tabsEl.scrollLeft = right + pad - tabsEl.clientWidth;
  };
  onMount(() => {
    const ro = new ResizeObserver(measure);
    ro.observe(tabsEl);
    onCleanup(() => ro.disconnect());
  });
  createEffect(() => {
    leaves().length;
    queueMicrotask(measure);
  });
  const openTabList = (e: MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const items = leaves().map((l) => ({ label: ws.leafTitle(l), icon: ws.leafIcon(l), onClick: () => ws.setActiveLeaf(l) }));
    app.ui.menu(items, { x: Math.max(8, r.right - 240), y: r.bottom + 4 });
  };

  const tabIndexAt = (x: number) => {
    const tabs = [...strip.querySelectorAll<HTMLElement>('.ws-tab')];
    for (let i = 0; i < tabs.length; i++) {
      const r = tabs[i].getBoundingClientRect();
      if (x < r.left + r.width / 2) return i;
    }
    return tabs.length;
  };

  const onStripOver = (e: DragEvent) => {
    if (!hasType(e, LEAF_MIME)) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = 'move';
    setInsertAt(tabIndexAt(e.clientX));
  };
  const onStripDrop = (e: DragEvent) => {
    const id = e.dataTransfer?.getData(LEAF_MIME);
    const at = insertAt();
    setInsertAt(null);
    if (!id) return;
    e.preventDefault();
    ws.moveLeaf(id, props.node.id, at ?? undefined);
  };

  const onBodyOver = (e: DragEvent) => {
    if (!hasType(e, LEAF_MIME) && !hasType(e, PATHS_MIME)) return;
    e.preventDefault();
    setZone(dropEdge(e, body));
  };
  const onBodyDrop = async (e: DragEvent) => {
    const z = zone();
    setZone(null);
    if (!z || !e.dataTransfer) return;
    e.preventDefault();
    let id = e.dataTransfer.getData(LEAF_MIME);
    if (!id) {
      const paths: string[] = JSON.parse(e.dataTransfer.getData(PATHS_MIME) || '[]');
      const file = paths.find((p) => !app.vault.get(p)?.isFolder);
      if (!file) return;
      const type = ws.viewTypeForExt(app.vault.get(file)?.ext ?? '', file);
      const leaf = ws.createLeaf({ type, file }, props.node.id);
      if (z === 'center') return;
      id = leaf.id;
    }
    if (z === 'center') ws.moveLeaf(id, props.node.id);
    else ws.splitLeaf(id, props.node.id, z);
  };

  return (
    <div
      class="ws-group"
      classList={{ 'is-active': isActiveGroup(), 'is-top-left': props.topLeft, 'is-top-right': props.topRight }}
      data-group={props.node.id}
      onPointerDown={() => ws.setActiveGroup(props.node.id)}
    >
      <div
        ref={strip}
        class="ws-tabstrip"
        role="tablist"
        onDragOver={onStripOver}
        onDragLeave={(e) => !strip.contains(e.relatedTarget as Node) && setInsertAt(null)}
        onDrop={onStripDrop}
        onDblClick={(e) => (e.target === strip || (e.target as HTMLElement).classList.contains('ws-tabstrip-fill')) && ws.newTab(undefined, props.node.id)}
      >
        <div ref={tabsEl} class="ws-tabs">
          <For each={leaves()}>
            {(leaf, i) => (
              <Tab app={app} leaf={leaf} groupId={props.node.id} active={props.node.active === leaf.id} dropBefore={insertAt() === i()} />
            )}
          </For>
          <Show when={insertAt() === leaves().length}>
            <span class="ws-tab-drop-end" />
          </Show>
        </div>
        <IconButton class="ws-tab-new" icon="plus" label="New tab" onClick={() => ws.newTab(undefined, props.node.id)} />
        <div class="ws-tabstrip-fill" />
        <Show when={overflow()}>
          <IconButton class="ws-tab-list" icon="chevron-down" label="Show all tabs" aria-haspopup="menu" onClick={openTabList} />
        </Show>
      </div>
      <div ref={body} class="ws-group-body" onDragOver={onBodyOver} onDragLeave={(e) => !body.contains(e.relatedTarget as Node) && setZone(null)} onDrop={(e) => void onBodyDrop(e)}>
        <Show when={activeLeaf()} keyed>
          {(leaf) => (
            <div class="ws-leaf" data-leaf={leaf.id}>
              <Show when={leaf.viewState().type !== EMPTY_VIEW}>
                <ViewHeader app={app} leaf={leaf} />
              </Show>
              <LeafView app={app} leaf={leaf} />
            </div>
          )}
        </Show>
        <Show when={zone()}>{(z) => <div class={`ws-drop-zone is-${z()}`} />}</Show>
      </div>
    </div>
  );
}

function Tab(props: { app: App; leaf: LeafImpl; groupId: string; active: boolean; dropBefore: boolean }) {
  const app = props.app;
  const ws = wsOf(app);
  const title = () => ws.leafTitle(props.leaf);
  const status = () => ws.leafStatus(props.leaf);
  onCleanup(hideTooltip);
  let el!: HTMLDivElement;
  // The strip scrolls when tabs overflow, so a newly activated tab must be brought into view.
  createEffect(() => {
    if (props.active) queueMicrotask(() => el?.scrollIntoView({ inline: 'nearest', block: 'nearest' }));
  });
  return (
    <div
      ref={el}
      class="ws-tab"
      classList={{ 'is-active': props.active, 'is-pinned': props.leaf.pinned(), 'drop-before': props.dropBefore }}
      role="tab"
      aria-selected={props.active}
      tabIndex={props.active ? 0 : -1}
      draggable={true}
      data-leaf={props.leaf.id}
      onPointerEnter={(e) => props.leaf.viewState().file && showTooltip(e.currentTarget, props.leaf.viewState().file!, e)}
      onPointerLeave={hideTooltip}
      onMouseDown={(e) => {
        if (e.button === 1) e.preventDefault();
      }}
      onAuxClick={(e) => {
        if (e.button === 1 && !props.leaf.pinned()) ws.closeLeaf(props.leaf);
      }}
      onClick={() => ws.setActiveLeaf(props.leaf)}
      onContextMenu={(e) => {
        ws.setActiveLeaf(props.leaf);
        app.ui.menu(leafMenu(app, props.leaf), e);
      }}
      onDragStart={(e) => {
        hideTooltip();
        e.dataTransfer!.setData(LEAF_MIME, props.leaf.id);
        e.dataTransfer!.effectAllowed = 'move';
        document.body.classList.add('is-dragging-tab');
        // Deferred so the drag image is taken from the tab before it fades.
        requestAnimationFrame(() => el.classList.add('is-dragging'));
      }}
      onDragEnd={() => {
        el.classList.remove('is-dragging');
        document.body.classList.remove('is-dragging-tab');
      }}
      onKeyDown={(e) => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
          ws.cycleTab(e.key === 'ArrowRight' ? 1 : -1);
          queueMicrotask(() => (document.querySelector(`.ws-group[data-group="${props.groupId}"] .ws-tab.is-active`) as HTMLElement | null)?.focus());
        }
      }}
    >
      <span class="ws-tab-mark" data-status={status()} role={status() && 'img'} aria-label={status() && (status() === 'attention' ? 'Waiting for you' : 'Working')}>
        <Icon name={ws.leafIcon(props.leaf)} size={14} class="ws-tab-icon" />
      </span>
      <span class="ws-tab-title">{title()}</span>
      <Show
        when={!props.leaf.pinned()}
        fallback={
          <button type="button" class="ws-tab-close" aria-label="Unpin" onClick={(e) => (e.stopPropagation(), props.leaf.setPinned(false))}>
            <Icon name="pin" size={12} />
          </button>
        }
      >
        <button
          type="button"
          class="ws-tab-close"
          aria-label="Close tab"
          onClick={(e) => {
            e.stopPropagation();
            ws.closeLeaf(props.leaf);
          }}
        >
          <Icon name="x" size={14} />
        </button>
      </Show>
    </div>
  );
}
