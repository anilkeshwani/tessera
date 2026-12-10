import { createSignal, For, Show } from 'solid-js';
import { Icon } from '@/ui/primitives';
import { CardCover } from './CardsLayout';
import { CellValue, fileTitle } from './cell';
import { CellEditor, isEditable, rawValue } from './editors';
import { keyedList } from './keyed';
import type { ResultRow, Value } from './engine';
import type { ColumnInfo, LayoutProps } from './layout';
import { openRow, rowOpenMenu, rowOpenTarget } from './rowOpen';

export function boardTitle(props: LayoutProps, row: ResultRow): string {
  return props.app.titles?.get()?.displayTitle(row.path) ?? fileTitle(row.file);
}

export function BoardCardValue(p: { layout: LayoutProps; row: ResultRow; info: ColumnInfo; value: Value }) {
  return <CellValue value={p.value} app={p.layout.app} sourcePath={p.layout.sourcePath} rowPath={p.row.path}
    peek={p.layout.peek} type={p.info.type} numberFormat={p.info.numberFormat} color={p.info.color} />;
}

export function BoardCard(p: {
  layout: LayoutProps;
  row: ResultRow;
  infos: ColumnInfo[];
  image: string;
  selected: boolean;
  canLift: boolean;
  instructions: string;
  onSelect: (extend: boolean) => void;
  onPointer: (e: PointerEvent) => void;
  onKey: (e: KeyboardEvent) => boolean;
}) {
  const { app, ctl, peek } = p.layout;
  const title = () => boardTitle(p.layout, p.row);
  // A new object per opening, so a late save from an earlier editor on the same field is told apart.
  const [editing, setEditing] = createSignal<{ id: string } | null>(null);
  const menu = (at: MouseEvent | { x: number; y: number }) => app.ui.menu(rowOpenMenu(app, p.row.path, peek), at);
  const isControl = (target: EventTarget | null) => (target as HTMLElement)?.closest('button, a, input, select, textarea');
  // A field lives as long as its column's id and type, so an open editor survives a re-evaluation.
  const fields = keyedList(() => p.infos, (info) => `${info.type}:${info.col.id}`);
  const Field = (f: { info: ColumnInfo }) => {
    let anchor!: HTMLButtonElement;
    const { type } = f.info;
    const id = f.info.col.id;
    const col = () => f.info.col;
    const value = () => p.row.cells[f.info.index];
    const editable = () => ctl.writable() && isEditable(col(), p.row, type);
    const start = () => {
      if (type !== 'checkbox') {
        setEditing({ id });
        return;
      }
      const { name, label } = col();
      void ctl.history.write([{ path: p.row.path, values: { [name]: rawValue(p.row, name) !== true } }])
        .catch((e: Error) => app.ui.notice(`Could not save "${label}": ${e.message}`, { kind: 'error' }));
    };
    return (
      <div class="db-board-field" title={col().label}>
        <Show when={type === 'checkbox' || type === 'number'}><span class="db-board-field-prefix">{col().label}</span></Show>
        <div class="db-board-field-value" classList={{ 'is-editing': editing()?.id === id }}>
          <Show when={editing()?.id === id ? editing() : null} keyed fallback={
            <Show when={value() !== null && value() !== undefined && value() !== ''} fallback={<span class="db-board-field-empty">Empty</span>}>
              <BoardCardValue layout={p.layout} row={p.row} info={f.info} value={value()} />
            </Show>
          }>{(session) => (
            <CellEditor app={app} ctl={ctl} row={p.row} column={col()} type={type} anchor={anchor} onDone={() => {
              // A save resolves after its write, by which time another editor may be open.
              if (editing() !== session) return;
              setEditing(null);
              if (anchor.isConnected) anchor.focus({ preventScroll: true });
            }} />
          )}</Show>
        </div>
        <Show when={editable()}>
          <button ref={anchor} type="button" class="db-icon-btn db-board-field-edit" aria-label={`Edit ${col().label}`} title={`Edit ${col().label}`} onClick={start}>
            <Icon name={type === 'checkbox' ? 'square-check' : 'pencil'} size={12} />
          </button>
        </Show>
      </div>
    );
  };
  return (
    <article class="db-card db-board-card-content" classList={{ 'is-peeked': p.layout.peeked?.() === p.row.path, 'is-selected': p.selected }}
      tabIndex={0} aria-label={title()} aria-describedby={p.canLift ? p.instructions : undefined} aria-keyshortcuts={p.canLift ? 'Space' : undefined} data-board-card={p.row.path}
      onPointerDown={(e) => {
        if ((e.target as HTMLElement).closest('button:not(.db-board-grip), a, input')) return;
        if (e.pointerType === 'touch' && !(e.target as HTMLElement).closest('.db-board-grip')) return;
        if (!(e.metaKey || e.ctrlKey || e.shiftKey) && p.canLift) p.onPointer(e);
      }}
      onDragStart={(e) => e.preventDefault()}
      onClick={(e) => {
        if (isControl(e.target) || e.defaultPrevented) return;
        if (e.shiftKey || ((e.metaKey || e.ctrlKey) && !e.altKey)) p.onSelect(e.shiftKey);
        else openRow(app, p.row.path, rowOpenTarget(e), peek);
      }}
      onContextMenu={(e) => {
        if ((e.target as HTMLElement).closest('input')) return;
        e.preventDefault();
        menu(e);
      }}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget && !(e.target as HTMLElement).closest('.db-board-grip')) return;
        if (p.onKey(e)) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          openRow(app, p.row.path, rowOpenTarget(e), peek);
        } else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
          e.preventDefault();
          const r = e.currentTarget.getBoundingClientRect();
          menu({ x: r.left, y: r.bottom });
        }
      }}>
      <Show when={p.image}><CardCover props={p.layout} row={p.row} imageProp={p.image} /></Show>
      <div class="db-card-body">
        <div class="db-card-title">
          <button class="db-board-select" type="button" aria-label={`Select ${title()}`} aria-pressed={p.selected} onClick={(e) => p.onSelect(e.shiftKey)}>
            <Icon name={p.selected ? 'square-check' : 'file-text'} size={14} />
          </button>
          <span class="bs-filename" title={title()}>{title()}</span>
          <Show when={p.canLift}>
            <button type="button" class="db-icon-btn db-board-grip" aria-label={`Move ${title()}`} title="Move card (Space)"
              onClick={(e) => {
                if (e.detail === 0) p.onKey(new KeyboardEvent('keydown', { key: ' ' }));
              }}>
              <Icon name="grip-vertical" size={14} />
            </button>
          </Show>
        </div>
        <Show when={p.infos.length}><div class="db-board-fields"><For each={fields()}>{(field) => <Field info={field.item()} />}</For></div></Show>
      </div>
    </article>
  );
}
