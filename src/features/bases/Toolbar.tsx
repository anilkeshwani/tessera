import { createSignal, For, onCleanup, onMount, Show, type JSX } from 'solid-js';
import { Portal } from 'solid-js/web';
import type { App } from '@/core/app';
import { Icon, Sheet } from '@/ui/primitives';
import type { BaseController } from './controller';
import type { Filter } from './engine';
import { FilterPanel, GroupPanel, PropertiesPanel, SortPanel } from './panels';

type PanelId = 'sort' | 'filter' | 'group' | 'props';

function countConditions(f: Filter | undefined): number {
  if (f === undefined) return 0;
  if (typeof f === 'string') return f.trim() ? 1 : 0;
  const list = (Object.values(f)[0] ?? []) as Filter[];
  return list.reduce((n, x) => n + countConditions(x), 0);
}

const TITLES: Record<PanelId, string> = { sort: 'Sort', filter: 'Filter', group: 'Group', props: 'Properties' };
const ICONS: Record<PanelId, string> = { sort: 'arrow-up-down', filter: 'filter', group: 'layers', props: 'list-checks' };

function Panel(props: { id: PanelId; ctl: BaseController }): JSX.Element {
  switch (props.id) {
    case 'sort': return <SortPanel ctl={props.ctl} />;
    case 'filter': return <FilterPanel ctl={props.ctl} />;
    case 'group': return <GroupPanel ctl={props.ctl} />;
    default: return <PropertiesPanel ctl={props.ctl} />;
  }
}

export function Toolbar(props: { app: App; ctl: BaseController; mobile: boolean }) {
  const [open, setOpen] = createSignal<PanelId | null>(null);
  const [sheet, setSheet] = createSignal(false);
  let root!: HTMLDivElement;

  onMount(() => {
    const onDown = (e: PointerEvent) => {
      if (open() && !(e.target as HTMLElement).closest('.bs-popover, .bs-toolbar-btn')) setOpen(null);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(null);
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    onCleanup(() => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    });
  });

  const badge = (id: PanelId): number => {
    const v = props.ctl.view();
    if (id === 'sort') return v?.sort?.length ?? 0;
    if (id === 'filter') return countConditions(props.ctl.def().filters) + countConditions(v?.filters);
    if (id === 'group') return v?.groupBy ? 1 : 0;
    return 0;
  };

  const newButton = (
    <button type="button" class="bs-btn bs-btn-primary bs-new" onClick={() => void props.ctl.createNote()}>
      <Icon name="plus" size={14} /> <span class="bs-btn-text">New</span>
    </button>
  );

  return (
    <div class="bs-toolbar" ref={root}>
      <Show
        when={!props.mobile}
        fallback={
          <>
            <button type="button" class="bs-btn bs-toolbar-btn" aria-label="Options" onClick={() => setSheet(true)}>
              <Icon name="sliders-horizontal" size={16} /> Options
            </button>
            <span class="bs-spacer" />
            {newButton}
            <Show when={sheet()}>
              <Portal>
                <Sheet title="Base options" class="bs-sheet" onClose={() => setSheet(false)}>
                  <div class="bs-sheet-body">
                    <For each={['filter', 'sort', 'group', 'props'] as PanelId[]}>
                      {(id) => (
                        <div class="bs-sheet-section">
                          <button type="button" class="sheet-row" aria-expanded={open() === id} onClick={() => setOpen(open() === id ? null : id)}>
                            <Icon name={ICONS[id]} size={18} />
                            <span>{TITLES[id]}</span>
                            <Show when={badge(id)}>
                              <span class="bs-badge">{badge(id)}</span>
                            </Show>
                            <Icon name={open() === id ? 'chevron-up' : 'chevron-down'} size={16} />
                          </button>
                          <Show when={open() === id}>
                            <Panel id={id} ctl={props.ctl} />
                          </Show>
                        </div>
                      )}
                    </For>
                  </div>
                </Sheet>
              </Portal>
            </Show>
          </>
        }
      >
        <For each={['sort', 'filter', 'group', 'props'] as PanelId[]}>
          {(id) => (
            <button
              type="button"
              class="bs-btn bs-toolbar-btn"
              classList={{ 'is-active': open() === id }}
              aria-expanded={open() === id}
              aria-label={TITLES[id]}
              onClick={() => setOpen(open() === id ? null : id)}
            >
              <Icon name={ICONS[id]} size={14} /> {TITLES[id]}
              <Show when={badge(id)}>
                <span class="bs-badge">{badge(id)}</span>
              </Show>
            </button>
          )}
        </For>
        <span class="bs-spacer" />
        {newButton}
        <Show when={open()}>
          {(id) => (
            <div class="bs-popover" role="dialog" aria-label={TITLES[id()]}>
              <Panel id={id()} ctl={props.ctl} />
            </div>
          )}
        </Show>
      </Show>
    </div>
  );
}
