import { createMemo, For, Match, Show, Switch } from 'solid-js';
import type { App } from '@/core/app';
import type { ViewProps } from '@/ui/api';
import { Icon } from '@/ui/primitives';
import './bases.css';
import { CardsLayout } from './CardsLayout';
import { createBaseController, type BaseController } from './controller';
import type { BaseDefinition, ViewDef } from './engine';
import { ListLayout } from './ListLayout';
import { TableLayout } from './TableLayout';
import { Toolbar } from './Toolbar';

const LAYOUT_ICONS: Record<string, string> = { table: 'table-2', cards: 'layout-grid', list: 'layout-list', kanban: 'kanban', map: 'map' };
const LAYOUTS = ['table', 'cards', 'list'] as const;

function uniqueName(def: BaseDefinition, base: string): string {
  const names = new Set(def.views.map((v) => v.name));
  if (!names.has(base)) return base;
  for (let i = 2; ; i++) if (!names.has(`${base} ${i}`)) return `${base} ${i}`;
}

export interface BaseSurfaceProps {
  app: App;
  ctl: BaseController;
  sourcePath: string;
  embed?: boolean;
  /** Hide the view tabs, because the embed names one view. */
  fixedView?: boolean;
  onViewChange?: (name: string) => void;
}

/** Tabs, toolbar and the active layout. Shared by the tab view, embeds and code blocks. */
export function BaseSurface(props: BaseSurfaceProps) {
  const { app, ctl } = props;
  const mobile = () => app.workspace.isMobile();
  const views = () => ctl.def().views;
  const select = (i: number) => {
    ctl.setViewIndex(i);
    props.onViewChange?.(views()[i]?.name ?? '');
  };

  const tabMenu = (i: number, ev: MouseEvent) => {
    const v = views()[i];
    if (!v) return;
    app.ui.menu(
      [
        {
          label: 'Rename view',
          icon: 'pencil',
          onClick: async () => {
            const name = await app.ui.prompt({ title: 'Rename view', value: v.name });
            if (name?.trim()) ctl.edit((d) => (d.views[i].name = name.trim()));
          },
        },
        {
          label: 'Duplicate view',
          icon: 'copy',
          onClick: () => {
            ctl.edit((d) => d.views.splice(i + 1, 0, { ...structuredClone(d.views[i]), name: uniqueName(d, `${v.name} copy`) }));
            select(i + 1);
          },
        },
        { type: 'separator' },
        ...LAYOUTS.map((t) => ({ label: `Show as ${t}`, icon: LAYOUT_ICONS[t], checked: v.type === t, onClick: () => ctl.edit((d) => (d.views[i].type = t)) })),
        { type: 'separator' },
        {
          label: 'Delete view',
          icon: 'trash-2',
          danger: true,
          disabled: views().length <= 1,
          onClick: async () => {
            if (!(await app.ui.confirm({ title: `Delete view "${v.name}"?`, confirmLabel: 'Delete', danger: true }))) return;
            ctl.edit((d) => d.views.splice(i, 1));
            select(Math.max(0, i - 1));
          },
        },
      ],
      ev,
    );
  };

  const addView = (ev: MouseEvent) =>
    app.ui.menu(
      LAYOUTS.map((t) => ({
        label: `Add ${t} view`,
        icon: LAYOUT_ICONS[t],
        onClick: () => {
          const order = ctl.view()?.order ?? ['file.name'];
          ctl.edit((d) => d.views.push({ type: t, name: uniqueName(d, t[0].toUpperCase() + t.slice(1)), order: [...order] }));
          select(views().length - 1);
        },
      })),
      ev,
    );

  const layout = createMemo(() => {
    const t = ctl.view()?.type ?? 'table';
    return t === 'cards' || t === 'list' ? t : 'table';
  });
  const unsupported = () => {
    const t = ctl.view()?.type;
    return t && !['table', 'cards', 'list'].includes(t) ? t : null;
  };

  return (
    <div class="bs-root" classList={{ 'is-embed': props.embed, 'is-mobile-layout': mobile() }}>
      <Show when={ctl.error()}>
        <div class="bs-banner is-error" role="alert">{ctl.error()}</div>
      </Show>
      <Show when={!ctl.error() && ctl.def().errors.length > 0}>
        <div class="bs-banner" role="status" title={ctl.def().errors.join('\n')}>
          <Icon name="info" size={14} /> {ctl.def().errors[0]}
          <Show when={ctl.def().errors.length > 1}> (+{ctl.def().errors.length - 1} more)</Show>
        </div>
      </Show>
      <Show when={!ctl.error()}>
        <Show when={!props.fixedView || views().length > 1}>
          <Show when={!props.fixedView}>
            <div class="bs-tabs" role="tablist">
              <For each={views()}>
                {(v: ViewDef, i) => (
                  <button
                    type="button"
                    class="bs-tab"
                    role="tab"
                    classList={{ 'is-active': ctl.viewIndex() === i() }}
                    aria-selected={ctl.viewIndex() === i()}
                    onClick={() => (ctl.viewIndex() === i() ? undefined : select(i()))}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      tabMenu(i(), e);
                    }}
                  >
                    <Icon name={LAYOUT_ICONS[v.type] ?? 'table-2'} size={14} />
                    <span>{v.name || v.type}</span>
                    <Show when={ctl.viewIndex() === i()}>
                      <span
                        class="bs-tab-menu"
                        role="button"
                        aria-label="View options"
                        tabIndex={0}
                        onClick={(e) => {
                          e.stopPropagation();
                          tabMenu(i(), e);
                        }}
                        onKeyDown={(e) => e.key === 'Enter' && tabMenu(i(), e as unknown as MouseEvent)}
                      >
                        <Icon name="chevron-down" size={12} />
                      </span>
                    </Show>
                  </button>
                )}
              </For>
              <Show when={ctl.writable()}>
                <button type="button" class="bs-tab bs-tab-add" aria-label="Add view" onClick={addView}>
                  <Icon name="plus" size={14} />
                </button>
              </Show>
            </div>
          </Show>
        </Show>
        <Show when={ctl.writable() && ctl.view()}>
          <Toolbar app={app} ctl={ctl} mobile={mobile()} />
        </Show>
        <Show when={unsupported()}>
          <div class="bs-banner">
            <Icon name="info" size={14} /> {unsupported()} views are not supported yet. Showing this view as a table.
          </div>
        </Show>
        <Show
          when={ctl.result()}
          fallback={<div class="bs-empty">{ctl.loading() ? 'Loading' : 'No view in this base'}</div>}
        >
          {(result) => (
            <div class="bs-content">
              <Switch>
                <Match when={layout() === 'table'}>
                  <TableLayout app={app} ctl={ctl} result={result()} sourcePath={props.sourcePath} embed={props.embed} />
                </Match>
                <Match when={layout() === 'cards'}>
                  <CardsLayout app={app} ctl={ctl} result={result()} sourcePath={props.sourcePath} embed={props.embed} />
                </Match>
                <Match when={layout() === 'list'}>
                  <ListLayout app={app} ctl={ctl} result={result()} sourcePath={props.sourcePath} embed={props.embed} />
                </Match>
              </Switch>
              <div class="bs-status">
                {result().total} {result().total === 1 ? 'result' : 'results'}
                <Show when={result().rows.length < result().total}> (showing {result().rows.length})</Show>
                <Show when={result().errors.length > 0}>
                  <span class="bs-status-error" title={result().errors.join('\n')}> · {result().errors.length} {result().errors.length === 1 ? 'error' : 'errors'}</span>
                </Show>
              </div>
            </div>
          )}
        </Show>
      </Show>
    </div>
  );
}

/** The workspace view for `.base` files. */
export function BaseView(props: ViewProps & { app: App }) {
  const path = () => props.leaf.viewState().file ?? '';
  const initial = props.leaf.viewState().state?.view;
  const ctl = createBaseController({
    app: props.app,
    path: path(),
    thisPath: () => path(),
    initialView: typeof initial === 'string' ? initial : null,
  });
  return <BaseSurface app={props.app} ctl={ctl} sourcePath={path()} onViewChange={(name) => props.leaf.patchState({ view: name })} />;
}
