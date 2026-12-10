import { DateText } from '@/editor/properties/DateField';
import { createMemo, createRenderEffect, For, Show, untrack } from 'solid-js';
import { Icon, VirtualList } from '@/ui/primitives';
import { CellValue, Chip, fileTitle } from './cell';
import { toStr, type ResultGroup, type ResultRow } from './engine';
import { columnInfos, summaryText, type LayoutProps } from './layout';
import { calcShortLabel, editTessera, sameProperty, tesseraOptions } from './viewOptions';
import { openRow, rowOpenTarget } from './rowOpen';
import { createGroupDrag } from './GroupDrag';
import { keyedList, type Keyed } from './keyed';

type Item = { kind: 'group'; group: ResultGroup; collapsed: boolean } | { kind: 'row'; row: ResultRow; n: number; group?: ResultGroup } | { kind: 'new' };
type RowItem = Extract<Item, { kind: 'row' }>;
type GroupItem = Extract<Item, { kind: 'group' }>;

// A row inside a group renders a grip, so grouping a list gives its rows new keys.
const itemKey = (it: Item) => it.kind === 'new' ? 'new'
  : it.kind === 'group' ? `group:${it.group.key === null ? 'none' : `value:${it.group.label}`}`
    : `${it.group ? 'grouped-row' : 'row'}:${it.row.path}`;

const ROW_H = 40;
const GROUP_H = 44;

/** Compact list: the page title on the left and the view's other properties trailing on the right. */
export function ListLayout(props: LayoutProps) {
  let scroller!: HTMLDivElement;
  const { bindGroup, Grip, Feedback, rowMenu } = createGroupDrag(props, () => scroller);
  const view = () => props.ctl.view();
  const markers = () => (view()?.markers === 'numbers' ? 'numbers' : view()?.markers === 'bullets' ? 'bullets' : 'none');
  const infos = createMemo(() => columnInfos(props));
  const collapsed = createMemo(() => new Set(tesseraOptions(view()).collapsed ?? []));
  const groupInfo = () => infos().find((i) => sameProperty(i.col.id, view()?.groupBy?.property));

  const items = createMemo<Item[]>(() => {
    const r = props.result;
    const tail: Item[] = props.ctl.writable() ? [{ kind: 'new' }] : [];
    if (!r.groups) return [...r.rows.map<Item>((row, i) => ({ kind: 'row', row, n: i + 1 })), ...tail];
    return [
      ...r.groups.flatMap<Item>((g) => {
        const closed = collapsed().has(g.label);
        return [{ kind: 'group', group: g, collapsed: closed }, ...(closed ? [] : g.rows.map<Item>((row, i) => ({ kind: 'row', row, n: i + 1, group: g })))];
      }),
      ...tail,
    ];
  });
  // Rows keep their element while their note stays in the list, so focus survives a re-evaluation.
  const entries = keyedList(items, itemKey);
  const shownProps = keyedList(() => infos().slice(1), (info) => `${info.type}:${info.col.id}`);
  const toggle = (label: string) =>
    props.ctl.editView((v) =>
      editTessera(v, (t) => {
        const s = new Set(t.collapsed ?? []);
        if (s.has(label)) s.delete(label);
        else s.add(label);
        t.collapsed = [...s];
      }),
    );
  const open = (row: ResultRow, e: MouseEvent | KeyboardEvent) => openRow(props.app, row.path, rowOpenTarget(e), props.peek);

  const heightOf = (it: Item) => (it.kind === 'group' ? GROUP_H : ROW_H);
  const embedHeight = () => Math.min(items().reduce((n, it) => n + heightOf(it), 0) + 8, 440);

  return (
    <div class="db-list-wrap" style={{ height: props.embed ? `${embedHeight()}px` : undefined }}>
      <Show when={props.result.groups}><Feedback /></Show>
      <VirtualList<Keyed<Item>> ref={(handle) => { scroller = handle.element; }} tabIndex={-1}
        items={entries()} rowHeight={(entry) => (entry.key.startsWith('group:') ? GROUP_H : ROW_H)} class="db-list" overscan={10} padding={4}>
        {(entry) => untrack(() => {
          // VirtualList inserts this result inside a tracked scope; reads here must not remount the row.
          const kind = entry.item().kind;
          if (kind === 'new') {
            return (
              <button type="button" class="db-list-new" onClick={() => props.newPage()}>
                <Icon name="plus" size={14} />
                <span>New page</span>
              </button>
            );
          }
          if (kind === 'group') {
            const item = () => entry.item() as GroupItem;
            const g = () => item().group;
            return (
              <div ref={(el) => createRenderEffect(() => bindGroup(el, g()))} class="db-list-group">
                <button type="button" class="db-section-head" aria-expanded={!item().collapsed} onClick={() => toggle(g().label)}>
                  <Icon name="chevron-right" size={14} class={`db-group-chevron${!item().collapsed ? ' is-open' : ''}`} />
                  <Show when={g().key !== null && ['select', 'multiselect', 'tags'].includes(groupInfo()?.type ?? '')} fallback={<span class="db-group-label"><Show when={g().key instanceof Date} fallback={g().label}><DateText app={props.app} value={g().key} withTime={groupInfo()?.type === 'datetime'} /></Show></span>}>
                    <Chip label={g().label} color={groupInfo()!.color(g().label)} />
                  </Show>
                  <span class="db-group-count">{g().rows.length}</span>
                </button>
                <span class="db-spacer" />
                <For each={infos()}>
                  {(info) => (
                    <Show when={g().summaries[info.index]}>
                      <span class="db-list-calc">
                        <span class="db-calc-label">{info.col.label} {calcShortLabel(g().summaries[info.index]!.name)}</span>
                        <span class="db-calc-value">{summaryText(g().summaries[info.index], info, props.app)}</span>
                      </span>
                    </Show>
                  )}
                </For>
              </div>
            );
          }
          const item = () => entry.item() as RowItem;
          const row = () => item().row;
          const content = (
            <div
              class="db-list-row"
              classList={{ 'is-peeked': props.peeked?.() === row().path }}
              role="button"
              tabIndex={0}
              data-path={row().path}
              onClick={(e) => open(row(), e)}
              onContextMenu={(e) => {
                e.preventDefault();
                rowMenu(row(), item().group, e);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') open(row(), e);
                else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
                  e.preventDefault();
                  const r = e.currentTarget.getBoundingClientRect();
                  rowMenu(row(), item().group, { x: r.left, y: r.bottom });
                }
              }}
            >
              <Show when={markers() !== 'none'}>
                <span class="db-list-marker">{markers() === 'numbers' ? `${item().n}.` : '•'}</span>
              </Show>
              <Icon name="file-text" size={15} class="db-list-icon" />
              <span class="db-list-title bs-filename">
                <Show when={infos()[0]?.type === 'title'} fallback={<CellValue value={row().cells[0] ?? null} app={props.app} sourcePath={props.sourcePath} rowPath={row().path} peek={props.peek} />}>
                  {fileTitle(row().file)}
                </Show>
              </span>
              <span class="db-spacer" />
              <span class="db-list-props">
                <For each={shownProps()}>
                  {({ item: info }) => (
                    <Show when={row().cells[info().index] !== null && toStr(row().cells[info().index]) !== ''}>
                      <span class="db-list-prop" classList={{ [`is-${info().type}`]: true }} title={info().col.label}>
                        <CellValue value={row().cells[info().index]} app={props.app} sourcePath={props.sourcePath} rowPath={row().path} peek={props.peek} type={info().type} numberFormat={info().numberFormat} color={info().color} />
                      </span>
                    </Show>
                  )}
                </For>
              </span>
            </div>
          );
          return item().group ? (
            <div ref={(el) => createRenderEffect(() => bindGroup(el, item().group))} class="db-list-entry">
              <Grip row={row()} group={item().group!} />
              {content}
            </div>
          ) : content;
        })}
      </VirtualList>
    </div>
  );
}
