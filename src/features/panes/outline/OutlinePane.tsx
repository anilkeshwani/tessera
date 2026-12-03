import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from 'solid-js';
import type { App } from '@/core/app';
import { stripHeadingForLink } from '@/core/links';
import { parseMarkdown } from '@/core/metadata/parse';
import type { HeadingRef } from '@/core/metadata/types';
import { Icon } from '@/ui/Icon';
import { IconButton } from '@/ui/primitives/controls';
import { longPress } from '@/ui/primitives/gestures';
import { copyToClipboard, currentText, EmptyState, FilterBox, useDocVersion, useMetadataVersion } from '../shared/common';
import {
  headingAtLine, moveSection, outlineNodes, siblingIndex, subtreeEnd, visibleOutline, type DropPosition, type OutlineNode,
} from './section';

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

  const active = () => app.workspace.activeFile();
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

  // The editor emits no cursor or scroll events for panes, so the current heading is sampled.
  function sample(): void {
    const ed = liveEditor();
    if (!ed || document.hidden) {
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
  onMount(() => {
    const t = setInterval(sample, 300);
    onCleanup(() => clearInterval(t));
  });
  createEffect(on([active, headings], () => queueMicrotask(sample)));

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
    else void app.workspace.openFile(p, { state: { subpath } });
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
      else await app.vault.process(p, () => next);
    } catch (err) {
      console.error('moving section failed', err);
      app.ui.notice('Could not move the section', { kind: 'error' });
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
    <div class="ou">
      <div class="ps-toolbar">
        <span class="ps-toolbar-title">
          <Show when={headings().length}>{headings().length} {headings().length === 1 ? 'heading' : 'headings'}</Show>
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
      <Show when={active()} fallback={<EmptyState icon="list-tree" title="No note open">Open a note to see its headings.</EmptyState>}>
        <Show
          when={rows().length > 0}
          fallback={
            <EmptyState icon="list-tree" title={headings().length ? 'No headings match' : 'No headings'}>
              {headings().length ? 'Try a different filter.' : 'Start a line with # to add a heading. It shows up here.'}
            </EmptyState>
          }
        >
          <div class="ou-list ps-scroll" role="tree" aria-label="Outline">
            <For each={rows()}>
              {(node) => {
                const isCurrent = () => current() === node.index;
                const isCollapsed = () => collapsed().has(node.key);
                const target = () => drop();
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
                    <span class="ou-text" data-level={node.level}>{node.heading || '(empty heading)'}</span>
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
            </For>
          </div>
        </Show>
      </Show>
    </div>
  );
}
