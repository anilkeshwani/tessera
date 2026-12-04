import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from 'solid-js';
import { Portal } from 'solid-js/web';
import type { App } from '@/core/app';
import { Icon } from '@/ui/primitives';
import { CellValue, fileTitle } from './cell';
import type { BaseController } from './controller';
import { CellEditor, isEditable, rawValue } from './editors';
import { columnInfos, type ColumnInfo } from './layout';
import { TYPE_ICONS } from './viewOptions';
import { setProp } from './values';

/**
 * Side peek: a sheet on the right that shows one page of the database, its properties (editable
 * with the same editors as the table) and its rendered note. Escape or the close button hides it.
 */
export function Peek(props: { app: App; ctl: BaseController; path: string; sourcePath: string; onClose: () => void }) {
  let sheet!: HTMLDivElement;
  let body!: HTMLDivElement;
  const [editing, setEditing] = createSignal<{ id: string; el: HTMLElement } | null>(null);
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

  let dispose: (() => void) | null = null;
  const render = async () => {
    const path = props.path;
    if (!exists()) return;
    try {
      const [text, editor] = await Promise.all([props.app.vault.read(path), import('@/editor')]);
      if (path !== props.path || !body) return;
      dispose?.();
      const h = editor.renderMarkdown(props.app, text, path, body, { frontmatter: 'hidden', scrollRoot: sheet });
      dispose = () => h.dispose();
    } catch (e) {
      body.textContent = `Could not show this page: ${(e as Error).message}`;
    }
  };
  createEffect(on(() => props.path, () => void render()));

  onMount(() => {
    const offModify = props.app.vault.on('modify', (entry) => {
      if (entry.path === props.path) void render();
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('.db-pop, .menu-layer .menu, .modal-layer')) return;
      e.preventDefault();
      e.stopPropagation();
      props.onClose();
    };
    const onDown = (e: PointerEvent) => {
      const t = e.target as HTMLElement;
      if (sheet.contains(t) || t.closest('.db-root, .db-pop, .menu-layer, .modal-layer')) return;
      props.onClose();
    };
    window.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onDown, true);
    queueMicrotask(() => sheet.focus({ preventScroll: true }));
    onCleanup(() => {
      offModify();
      dispose?.();
      window.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onDown, true);
    });
  });

  const PropRow = (p: { info: ColumnInfo }) => {
    let valueEl!: HTMLDivElement;
    const r = () => row();
    const editable = () => !!r() && props.ctl.writable() && isEditable(p.info.col, r()!, p.info.type);
    const isEditing = () => editing()?.id === p.info.col.id;
    const start = () => {
      const rr = r();
      if (!rr || !editable()) return;
      if (p.info.type === 'checkbox') {
        void props.app.files.processFrontmatter(rr.path, (fm) => {
          setProp(fm, p.info.col.name, !(rawValue(rr, p.info.col.name) === true));
        });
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

  return (
    <Portal>
      <aside ref={sheet} class="db-peek" role="dialog" aria-label={`Page: ${name()}`} tabIndex={-1}>
        <div class="db-peek-bar">
          <button type="button" class="db-icon-btn" aria-label="Close side peek" title="Close (Escape)" onClick={props.onClose}>
            <Icon name="panel-right-close" size={16} />
          </button>
          <span class="db-spacer" />
          <button
            type="button"
            class="db-btn is-ghost"
            onClick={() => {
              props.onClose();
              void props.app.workspace.openFile(props.path);
            }}
          >
            <Icon name="maximize-2" size={14} /> Open as page
          </button>
          <button type="button" class="db-icon-btn" aria-label="Open in a new tab" title="Open in a new tab" onClick={() => void props.app.workspace.openFile(props.path, { target: 'tab' })}>
            <Icon name="external-link" size={15} />
          </button>
        </div>
        <div class="db-peek-scroll">
          <h1 class="db-peek-title">{name()}</h1>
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
    </Portal>
  );
}
