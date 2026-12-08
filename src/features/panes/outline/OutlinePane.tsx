import { createEffect, createMemo, createSignal, on, onCleanup, onMount, Show } from 'solid-js';
import type { App } from '@/core/app';
import { stripHeadingForLink } from '@/core/links';
import { parseMarkdown } from '@/core/metadata/parse';
import type { HeadingRef } from '@/core/metadata/types';
import { Icon } from '@/ui/Icon';
import { IconButton } from '@/ui/primitives/controls';
import { longPress } from '@/ui/primitives/gestures';
import { VirtualList, type VirtualListHandle } from '@/ui/primitives/VirtualList';
import { copyToClipboard, currentText, EmptyState, FilterBox, useDocVersion, useMetadataVersion } from '../shared/common';
import {
  headingAtLine, moveSection, outlineNodes, siblingIndex, subtreeEnd, visibleOutline, type DropPosition, type OutlineNode,
} from './section';
import { headingLabel } from './headingText';
import { renameHeading } from './renameHeading';

const DRAG_MIME = 'application/x-tessera-heading';

export function OutlinePane(props: { app: App }) {
  const app = props.app;
  const metaVersion = useMetadataVersion(app, 150);
  const docVersion = useDocVersion(250);
  const [filter, setFilter] = createSignal('');
  const [collapsed, setCollapsed] = createSignal<Set<string>>(new Set(), { equals: false });
  const [current, setCurrent] = createSignal(-1);
  const [drag, setDrag] = createSignal<{ from: number } | null>(null);
  const [drop, setDrop] = createSignal<{ index: number; where: DropPosition } | null>(null);

  let root!: HTMLDivElement;
  let list: VirtualListHandle | undefined;
  let hovering = false;
  const active = () => app.workspace.contextFile();
  const liveEditor = () => {
    const ed = app.workspace.activeEditor();
    return ed && ed.path === active() ? ed : null;
  };

  const headings = createMemo<HeadingRef[]>(() => {
    metaVersion();
    docVersion();
    const p = active();
    if (!p) return [];
    const ed = liveEditor();
    return ed ? parseMarkdown(ed.getValue()).headings : (app.metadata.getCache(p)?.headings ?? []);
  });
  const nodes = createMemo(() => outlineNodes(headings()));
  const rows = createMemo(() => visibleOutline(nodes(), collapsed(), filter()));
  const filtering = () => filter().trim().length > 0;

  // The current heading is recomputed on the editor's scroll and selection events, once per frame at most.
  function sample(): void {
    const ed = liveEditor();
    // A hidden pane (another sidebar tab) has no layout, so there is nothing to follow.
    if (!ed || document.hidden || root.offsetParent === null) {
      setCurrent(-1);
      return;
    }
    let line: number;
    if (ed.hasFocus()) line = ed.getCursor().line;
    else {
      const cm = ed.cm;
      const y = cm.scrollDOM.getBoundingClientRect().top - cm.documentTop;
      line = ed.offsetToPos(cm.lineBlockAtHeight(Math.max(0, y)).from).line;
    }
    setCurrent(headingAtLine(headings(), line));
  }
  let frame = 0;
  const schedule = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      sample();
    });
  };
  onCleanup(() => cancelAnimationFrame(frame));
  createEffect(() => {
    const ed = liveEditor();
    if (!ed) return;
    const { scrollDOM, contentDOM } = ed.cm;
    const onSelection = () => ed.hasFocus() && schedule();
    scrollDOM.addEventListener('scroll', schedule, { passive: true });
    contentDOM.addEventListener('focus', schedule);
    contentDOM.addEventListener('blur', schedule);
    document.addEventListener('selectionchange', onSelection);
    onCleanup(() => {
      scrollDOM.removeEventListener('scroll', schedule);
      contentDOM.removeEventListener('focus', schedule);
      contentDOM.removeEventListener('blur', schedule);
      document.removeEventListener('selectionchange', onSelection);
    });
  });
  onMount(() => {
    // Switching to this sidebar tab or showing the window gives the pane layout again.
    const io = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(schedule);
    io?.observe(root);
    document.addEventListener('visibilitychange', schedule);
    onCleanup(() => {
      io?.disconnect();
      document.removeEventListener('visibilitychange', schedule);
    });
  });
  createEffect(on([active, headings], () => queueMicrotask(sample)));
  // Keep the current heading in view while the note scrolls, unless the pointer is in the list.
  createEffect(
    on(current, (c) => {
      if (c < 0 || hovering || !list) return;
      const i = rows().findIndex((n) => n.index === c);
      if (i >= 0) list.scrollToIndex(i, 'auto');
    }),
  );

  function jump(node: OutlineNode): void {
    const p = active();
    if (!p) return;
    const ed = liveEditor();
    if (ed) {
      const pos = { line: node.line, ch: 0 };
      ed.setCursor(pos);
      ed.scrollIntoView(pos, true);
      if (!app.workspace.isMobile()) ed.focus();
      setCurrent(node.index);
      return;
    }
    const subpath = `#${stripHeadingForLink(node.heading)}`;
    const leaf = app.workspace.activeLeaf();
    const vs = leaf?.viewState();
    if (leaf && vs?.file === p) leaf.setViewState({ ...vs, state: { ...vs.state, subpath } }, { replace: true });
    // A peeked note opens in its own tab, so the view that peeks it stays put.
    else void app.workspace.openFile(p, { state: { subpath }, target: leaf?.peekFile() === p ? 'tab' : undefined });
  }

  async function move(from: number, to: number, where: DropPosition): Promise<void> {
    const p = active();
    if (!p) return;
    try {
      const text = await currentText(app, p);
      const next = moveSection(text, from, to, where);
      if (next === null) return;
      const ed = liveEditor();
      if (ed) ed.setValue(next);
      // The section offsets belong to `text`; a note changed since then is left alone.
      else await app.vault.process(p, (cur) => {
        if (cur !== text) throw new Error(`"${p}" changed while moving the section`);
        return next;
      });
    } catch (err) {
      console.error('moving section failed', err);
      app.ui.notice('Could not move the section', { kind: 'error' });
    }
  }

  async function rename(node: OutlineNode): Promise<void> {
    const p = active();
    if (!p) return;
    const v = await app.ui.prompt({ title: 'Rename heading', value: node.heading, confirmLabel: 'Rename' });
    const next = v?.trim();
    if (!next || next === node.heading) return;
    try {
      const r = await renameHeading(app, p, node.index, node.heading, next);
      if (!r) app.ui.notice('The note changed, so the heading was not renamed', { kind: 'error' });
      else if (r.links) app.ui.notice(`Renamed the heading and updated ${r.links} ${r.links === 1 ? 'link' : 'links'} in ${r.notes} ${r.notes === 1 ? 'note' : 'notes'}`);
      else app.ui.notice('Renamed the heading');
    } catch (err) {
      console.error('renaming heading failed', err);
      app.ui.notice('Could not rename the heading', { kind: 'error' });
    }
  }

  const toggle = (key: string) =>
    setCollapsed((s) => {
      s.has(key) ? s.delete(key) : s.add(key);
      return s;
    });
  const anyCollapsed = () => collapsed().size > 0;

  function menu(node: OutlineNode, at: MouseEvent | { x: number; y: number }): void {
    const hs = headings();
    const up = siblingIndex(hs, node.index, -1);
    const down = siblingIndex(hs, node.index, 1);
    app.ui.menu(
      [
        { label: 'Go to heading', icon: 'arrow-right', onClick: () => jump(node) },
        { label: 'Rename heading...', icon: 'pencil', onClick: () => void rename(node) },
        { label: 'Move section up', icon: 'arrow-up', disabled: up === null, onClick: () => up !== null && void move(node.index, up, 'before') },
        { label: 'Move section down', icon: 'arrow-down', disabled: down === null, onClick: () => down !== null && void move(node.index, down, 'after') },
        { type: 'separator' },
        { label: 'Copy link to heading', icon: 'link', onClick: () => void copyToClipboard(app, app.metadata.generateLink(active()!, active()!, `#${stripHeadingForLink(node.heading)}`), 'Link copied') },
      ],
      at,
    );
  }

  function dropWhere(e: DragEvent, el: HTMLElement): DropPosition {
    const r = el.getBoundingClientRect();
    return e.clientY < r.top + r.height / 2 ? 'before' : 'after';
  }

  return (
    <div class="ou" ref={root} onPointerEnter={() => (hovering = true)} onPointerLeave={() => (hovering = false)}>
      <div class="ps-toolbar">
        <span class="ps-toolbar-title">
          <Show when={headings().length}>{headings().length.toLocaleString()} {headings().length === 1 ? 'heading' : 'headings'}</Show>
        </span>
        <span class="ps-toolbar-fill" />
        <IconButton
          icon={anyCollapsed() ? 'chevrons-up-down' : 'chevrons-down-up'}
          label={anyCollapsed() ? 'Expand all' : 'Collapse all'}
          disabled={!nodes().some((n) => n.hasChildren)}
          onClick={() => setCollapsed(anyCollapsed() ? new Set() : new Set(nodes().filter((n) => n.hasChildren).map((n) => n.key)))}
        />
      </div>
      <FilterBox value={filter()} onInput={setFilter} placeholder="Filter headings" />
      <Show when={active()} fallback={<EmptyState icon="document-outline" title="No note open">Open a note to see its headings.</EmptyState>}>
        <Show
          when={rows().length > 0}
          fallback={
            <EmptyState icon="document-outline" title={headings().length ? 'No headings match' : 'No headings'}>
              {headings().length ? 'Try a different filter.' : 'Start a line with # to add a heading. It shows up here.'}
            </EmptyState>
          }
        >
          <VirtualList<OutlineNode>
            items={rows()}
            rowHeight={app.workspace.isMobile() ? 40 : 26}
            class="ou-list"
            padding={2}
            role="tree"
            aria-label="Outline"
            ref={(h) => (list = h)}
          >
            {(node) => {
              const isCurrent = () => current() === node.index;
              const isCollapsed = () => collapsed().has(node.key);
              const target = () => drop();
              const label = headingLabel(node.heading) || '(empty heading)';
              return (
                <div
                  class="ou-row"
                  classList={{
                    'is-current': isCurrent(),
                    'is-dragging': drag()?.from === node.index,
                    'drop-before': target()?.index === node.index && target()?.where === 'before',
                    'drop-after': target()?.index === node.index && target()?.where === 'after',
                  }}
                  role="treeitem"
                  title={label}
                  aria-level={node.level}
                  aria-expanded={node.hasChildren ? !isCollapsed() : undefined}
                  aria-current={isCurrent() ? 'location' : undefined}
                  style={{ '--depth': filtering() ? 0 : node.depth }}
                  draggable={!app.workspace.isMobile() && !filtering()}
                  onDragStart={(e) => {
                    setDrag({ from: node.index });
                    e.dataTransfer?.setData(DRAG_MIME, String(node.index));
                    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
                  }}
                  onDragEnd={() => (setDrag(null), setDrop(null))}
                  onDragOver={(e) => {
                    const d = drag();
                    if (!d) return;
                    const inside = node.index >= d.from && node.index <= subtreeEnd(headings(), d.from);
                    if (inside) return setDrop(null);
                    e.preventDefault();
                    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
                    setDrop({ index: node.index, where: dropWhere(e, e.currentTarget) });
                  }}
                  onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setDrop(null)}
                  onDrop={(e) => {
                    e.preventDefault();
                    const d = drag();
                    const t = drop();
                    setDrag(null);
                    setDrop(null);
                    if (d && t) void move(d.from, t.index, t.where);
                  }}
                  onClick={() => jump(node)}
                  onContextMenu={(e) => { e.preventDefault(); menu(node, e); }}
                  {...longPress((p) => menu(node, p))}
                >
                  <span class="ou-indent" />
                  <button
                    type="button"
                    class="ou-chevron"
                    tabIndex={-1}
                    aria-label={isCollapsed() ? 'Expand' : 'Collapse'}
                    style={{ visibility: node.hasChildren && !filtering() ? 'visible' : 'hidden' }}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggle(node.key);
                    }}
                  >
                    <Icon name="chevron-right" size={14} class={`ps-chevron${isCollapsed() ? '' : ' is-open'}`} />
                  </button>
                  <span class="ou-text" data-level={node.level}>{label}</span>
                  <span class="ou-level" aria-hidden="true">H{node.level}</span>
                  <button
                    type="button"
                    class="icon-btn ou-more"
                    aria-label="Heading options"
                    onClick={(e) => {
                      e.stopPropagation();
                      menu(node, e);
                    }}
                  >
                    <Icon name="ellipsis" size={14} />
                  </button>
                </div>
              );
            }}
          </VirtualList>
        </Show>
      </Show>
    </div>
  );
}
