import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from 'solid-js';
import { Portal } from 'solid-js/web';
import type { App } from '@/core/app';
import { hideTooltip, Icon, showTooltip } from '@/ui/primitives';
import { CellValue, fileTitle } from './cell';
import type { BaseController } from './controller';
import { CellEditor, isEditable, rawValue } from './editors';
import { columnInfos, type ColumnInfo } from './layout';
import { rowHotkeys } from './rowOpen';
import { TYPE_ICONS } from './viewOptions';
import { historyKey } from './editHistory';

export type PeekPlacement = 'docked' | 'overlay' | 'sheet';

/**
 * Side peek: one page of the database beside the view, with its properties (editable with the table's
 * editors) and its rendered note. "docked" sits in the database tab's own row; "overlay" floats over
 * the tab that holds an embedded database; "sheet" covers the window where no tab holds the database.
 */
export function Peek(props: {
  app: App;
  ctl: BaseController;
  path: string;
  sourcePath: string;
  placement: PeekPlacement;
  mount?: Node;
  onClose: () => void;
}) {
  let sheet!: HTMLElement;
  let body!: HTMLDivElement;
  let scroller!: HTMLDivElement;
  const [editing, setEditing] = createSignal<{ id: string; el: HTMLElement } | null>(null);
  const [firstHeading, setFirstHeading] = createSignal('');
  const row = createMemo(() => props.ctl.result()?.rows.find((r) => r.path === props.path));
  const infos = createMemo(() => {
    const r = props.ctl.result();
    return r ? columnInfos({ app: props.app, ctl: props.ctl, result: r }).filter((i) => i.type !== 'title') : [];
  });
  const exists = () => !!props.app.vault.get(props.path);
  const name = () => {
    const r = row();
    if (r) return fileTitle(r.file);
    const p = props.path;
    return p.slice(p.lastIndexOf('/') + 1).replace(/\.md$/i, '');
  };
  const keys = rowHotkeys(props.app);
  const tip = (label: string, key?: string) => ({
    'aria-label': label,
    'aria-keyshortcuts': key === 'Esc' ? 'Escape' : undefined,
    onPointerEnter: (e: PointerEvent) => showTooltip(e.currentTarget as Element, key ? `${label} (${key})` : label, e),
    onPointerLeave: hideTooltip,
    onPointerDown: hideTooltip,
  });
  const openAs = (target: 'current' | 'tab') => {
    const path = props.path;
    if (target === 'current') props.onClose();
    void props.app.workspace.openFile(path, { target });
  };

  let dispose: (() => void) | null = null;
  let renderVersion = 0;
  const render = async () => {
    const version = ++renderVersion;
    const path = props.path;
    if (!exists()) return;
    try {
      const [text, editor] = await Promise.all([props.app.vault.read(path), import('@/editor')]);
      if (version !== renderVersion || path !== props.path || !body) return;
      dispose?.();
      const h = editor.renderMarkdown(props.app, text, path, body, { frontmatter: 'hidden', scrollRoot: sheet });
      dispose = () => h.dispose();
      const updateHeading = () => setFirstHeading(body.querySelector('h1, h2, h3, h4, h5, h6')?.textContent?.trim() ?? '');
      updateHeading();
      void h.done.then(() => { if (version === renderVersion) updateHeading(); });
    } catch (e) {
      if (version === renderVersion) body.textContent = `Could not show this page: ${(e as Error).message}`;
    }
  };
  createEffect(
    on(() => props.path, () => {
      // Another row starts at its top, not at the previous page's scroll position.
      if (scroller) scroller.scrollTop = 0;
      setFirstHeading('');
      void render();
    }),
  );

  onMount(() => {
    const offModify = props.app.vault.on('modify', (entry) => {
      if (entry.path === props.path) void render();
    });
    queueMicrotask(() => sheet.focus({ preventScroll: true }));
    onCleanup(() => {
      renderVersion++;
      offModify();
      dispose?.();
      hideTooltip();
    });
  });

  const onKeyDown = (e: KeyboardEvent) => {
    if (historyKey(e, props.ctl.history, props.app)) return;
    // Editors and popovers inside the peek handle their own Escape first.
    if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('.db-pop, .menu-layer .menu, .modal-layer')) return;
    e.preventDefault();
    e.stopPropagation();
    props.onClose();
  };

  const PropRow = (p: { info: ColumnInfo }) => {
    let valueEl!: HTMLDivElement;
    const r = () => row();
    const editable = () => !!r() && props.ctl.writable() && isEditable(p.info.col, r()!, p.info.type);
    const isEditing = () => editing()?.id === p.info.col.id;
    const start = () => {
      const rr = r();
      if (!rr || !editable()) return;
      if (p.info.type === 'checkbox') {
        void props.ctl.history.write([{ path: rr.path, values: { [p.info.col.name]: !(rawValue(rr, p.info.col.name) === true) } }])
          .catch((e: Error) => props.app.ui.notice(`Could not save: ${e.message}`, { kind: 'error' }));
        return;
      }
      setEditing({ id: p.info.col.id, el: valueEl });
    };
    return (
      <div class="db-peek-prop">
        <div class="db-peek-label">
          <Icon name={TYPE_ICONS[p.info.type]} size={14} />
          <span>{p.info.col.label}</span>
        </div>
        <div
          ref={valueEl}
          class="db-peek-value"
          classList={{ 'is-editable': editable(), 'is-editing': isEditing(), [`is-${p.info.type}`]: true }}
          tabIndex={editable() ? 0 : -1}
          role={editable() ? 'button' : undefined}
          aria-label={editable() ? `Edit ${p.info.col.label}` : undefined}
          onClick={start}
          onKeyDown={(e) => {
            if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) {
              e.preventDefault();
              start();
            }
          }}
        >
          <Show
            when={isEditing() && r()}
            fallback={
              <Show when={r() && r()!.cells[p.info.index] !== null && r()!.cells[p.info.index] !== undefined} fallback={<span class="db-peek-empty">Empty</span>}>
                <CellValue value={r()!.cells[p.info.index]} app={props.app} sourcePath={props.sourcePath} type={p.info.type} numberFormat={p.info.numberFormat} color={p.info.color} />
              </Show>
            }
          >
            <CellEditor
              app={props.app}
              ctl={props.ctl}
              row={r()!}
              column={p.info.col}
              type={p.info.type}
              anchor={valueEl}
              onDone={() => {
                setEditing(null);
                valueEl.focus({ preventScroll: true });
              }}
            />
          </Show>
        </div>
      </div>
    );
  };

  const sheetEl = (
    <aside
      ref={sheet}
      class="db-peek"
      classList={{ [`is-${props.placement}`]: true }}
      role="region"
      aria-label={`Side peek: ${name()}`}
      tabIndex={-1}
      data-path={props.path}
      onKeyDown={onKeyDown}
    >
      <div class="db-peek-bar">
        <button type="button" class="db-btn is-ghost db-peek-action" {...tip('Open as page')} onClick={() => openAs('current')}>
          <Icon name="maximize-2" size={14} />
          <span>Open as page</span>
        </button>
        <button type="button" class="db-icon-btn db-peek-icon" {...tip('Open in new tab')} onClick={() => openAs('tab')}>
          <Icon name="external-link" size={15} />
        </button>
        <span class="db-spacer" />
        <button type="button" class="db-icon-btn db-peek-icon" {...tip('Close side peek', keys.close)} onClick={props.onClose}>
          <Icon name="x" size={16} />
        </button>
      </div>
      <div ref={scroller} class="db-peek-scroll">
        <Show when={firstHeading() === name().trim()} fallback={<h1 class="db-peek-title">{name()}</h1>}>
          <div class="db-peek-breadcrumb" title={props.path}>{props.path}</div>
        </Show>
        <Show when={!exists()}>
          <div class="db-peek-missing">This page no longer exists.</div>
        </Show>
        <Show when={!row() && exists()}>
          <div class="db-peek-note">
            <Icon name="info" size={14} /> This page does not match the filters of the current view.
          </div>
        </Show>
        <div class="db-peek-props">
          <For each={infos()}>{(info) => <PropRow info={info} />}</For>
        </div>
        <div class="db-peek-divider" />
        <div ref={body} class="db-peek-body markdown-rendered" />
      </div>
    </aside>
  );
  return props.placement === 'docked' ? sheetEl : <Portal mount={props.mount}>{sheetEl}</Portal>;
}
