import { createMemo, For, Show } from 'solid-js';
import { VirtualList } from '@/ui/primitives';
import { CellValue, FileNameCell } from './cell';
import type { LayoutProps } from './TableLayout';
import { toStr, type ResultGroup, type ResultRow } from './engine';

type Item = { kind: 'group'; group: ResultGroup } | { kind: 'row'; row: ResultRow; n: number };

/** List layout: the first property is the item, the rest follow it joined by the separator (default ", "). */
export function ListLayout(props: LayoutProps) {
  const view = () => props.ctl.view();
  const markers = () => (view()?.markers === 'numbers' ? 'numbers' : view()?.markers === 'none' ? 'none' : 'bullets');
  const separator = () => (typeof view()?.separator === 'string' ? (view()!.separator as string) : ', ');

  const items = createMemo<Item[]>(() => {
    const r = props.result;
    if (!r.groups) return r.rows.map((row, i) => ({ kind: 'row', row, n: i + 1 }));
    return r.groups.flatMap<Item>((g) => [{ kind: 'group', group: g }, ...g.rows.map<Item>((row, i) => ({ kind: 'row', row, n: i + 1 }))]);
  });

  return (
    <Show when={items().length > 0} fallback={<div class="bs-empty">No results</div>}>
      <div class="bs-body-wrap" style={{ height: props.embed ? `${Math.min(items().length * 30, 420)}px` : undefined }}>
      <VirtualList<Item> items={items()} rowHeight={30} class="bs-list-body" overscan={10}>
        {(item) =>
          item.kind === 'group' ? (
            <div class="bs-list-group">
              {item.group.label} <span class="bs-group-count">{item.group.rows.length}</span>
            </div>
          ) : (
            <div class="bs-list-item">
              <span class="bs-list-marker">{markers() === 'bullets' ? '•' : markers() === 'numbers' ? `${item.n}.` : ''}</span>
              <span class="bs-list-primary">
                <Show when={props.result.columns[0]?.id === 'file.name'} fallback={<CellValue value={item.row.cells[0] ?? null} app={props.app} sourcePath={props.sourcePath} />}>
                  <FileNameCell file={item.row.file} app={props.app} />
                </Show>
              </span>
              <For each={props.result.columns.slice(1)}>
                {(col, i) => (
                  <Show when={item.row.cells[i() + 1] !== null && toStr(item.row.cells[i() + 1]) !== ''}>
                    <span class="bs-list-sep">{separator()}</span>
                    <span class="bs-list-prop" title={col.label}>
                      <CellValue value={item.row.cells[i() + 1]} app={props.app} sourcePath={props.sourcePath} columnId={col.id} />
                    </span>
                  </Show>
                )}
              </For>
            </div>
          )
        }
      </VirtualList>
      </div>
    </Show>
  );
}
