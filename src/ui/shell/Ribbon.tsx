import { createEffect, createMemo, For, on, Show, splitProps, type JSX } from 'solid-js';
import type { App } from '@/core/app';
import { Icon } from '../Icon';
import { hideTooltip, showTooltip } from '../primitives/Tooltip';
import { wsOf } from './leafMenu';
import { clickView, manageMenu, ribbonActions, ribbonViews, selectedView, viewCommand, withShortcut } from './ribbonModel';

type ButtonProps = Omit<JSX.ButtonHTMLAttributes<HTMLButtonElement>, 'title'> & { icon: string; label: string; tip?: string; badge?: number | null; selected?: boolean };

function RibbonButton(props: ButtonProps) {
  const [local, rest] = splitProps(props, ['icon', 'label', 'tip', 'badge', 'selected', 'class']);
  const count = () => (local.badge && local.badge > 0 ? local.badge : 0);
  return (
    <button
      type="button"
      tabindex={-1}
      {...rest}
      class={`ws-ribbon-btn ${local.class ?? ''}`}
      classList={{ 'is-selected': !!local.selected }}
      aria-label={count() ? `${local.label} (${count()})` : local.label}
      onPointerEnter={(e) => showTooltip(e.currentTarget, local.tip ?? local.label, e)}
      onPointerLeave={hideTooltip}
      onPointerDown={hideTooltip}
    >
      <Icon name={local.icon} size={20} />
      <Show when={count()}>
        <span class="ws-ribbon-badge" aria-hidden="true">{count() > 99 ? '99+' : count()}</span>
      </Show>
    </button>
  );
}

/**
 * The view switcher at the window's left edge, as in VS Code's activity bar: the sidebar toggle,
 * one button per left-side pane, the graph, plugin actions and the gear menu. Every theme and skin
 * shows the same items at the same size; skins only recolor it through the `--ribbon-*` tokens.
 * One tab stop: arrow keys move between the buttons.
 */
export function Ribbon(props: { app: App }) {
  const app = props.app;
  const ws = wsOf(app);
  const views = createMemo(() => ribbonViews(app));
  const actions = createMemo(() => ribbonActions(app));
  const selected = createMemo(() => selectedView(app));
  const hasGraph = createMemo(() => ws.viewList().some((v) => v.type === 'graph'));
  let bar!: HTMLDivElement;

  const buttons = () => [...bar.querySelectorAll<HTMLButtonElement>('.ws-ribbon-btn')];
  const setStop = (target: HTMLButtonElement | undefined) => {
    for (const b of buttons()) b.tabIndex = b === target ? 0 : -1;
  };
  // While focus is elsewhere the tab stop follows the shown view, so Tab lands where the user is.
  createEffect(
    on([selected, views, actions, hasGraph], () =>
      queueMicrotask(() => {
        if (!bar?.isConnected || bar.contains(document.activeElement)) return;
        const list = buttons();
        setStop(list.find((b) => b.getAttribute('aria-pressed') === 'true') ?? list[0]);
      }),
    ),
  );

  const onKeyDown = (e: KeyboardEvent) => {
    const list = buttons();
    const i = list.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) return;
    const next = e.key === 'ArrowDown' ? (i + 1) % list.length : e.key === 'ArrowUp' ? (i - 1 + list.length) % list.length : e.key === 'Home' ? 0 : e.key === 'End' ? list.length - 1 : -1;
    if (next < 0) return;
    e.preventDefault();
    hideTooltip();
    setStop(list[next]);
    list[next].focus();
  };

  const openManage = (e: MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    app.ui.menu(manageMenu(app), { x: r.right + 4, y: r.top });
  };
  const graphCmd = () => (app.commands.get('graph:open') ? 'graph:open' : undefined);

  return (
    <div
      ref={bar}
      class="ws-ribbon"
      role="toolbar"
      aria-orientation="vertical"
      aria-label="Ribbon"
      data-tooltip-side="right"
      onKeyDown={onKeyDown}
      onFocusIn={(e) => e.target instanceof HTMLButtonElement && setStop(e.target)}
    >
      <div class="ws-ribbon-top">
        <RibbonButton
          icon={ws.sidebars.left.open ? 'panel-left-close' : 'panel-left-open'}
          label="Toggle left sidebar"
          tip={withShortcut(app, ws.sidebars.left.open ? 'Collapse left sidebar' : 'Expand left sidebar', 'app:toggle-left-sidebar')}
          aria-expanded={ws.sidebars.left.open}
          data-ribbon-item="sidebar"
          data-command="app:toggle-left-sidebar"
          onClick={() => ws.toggleSidebar('left')}
        />
      </div>
      <div class="ws-ribbon-group ws-ribbon-views">
        <For each={views()}>
          {(p) => {
            const command = () => viewCommand(app, p.id);
            return (
              <RibbonButton
                icon={p.icon}
                label={p.title}
                tip={withShortcut(app, p.title, command())}
                badge={p.badge?.()}
                selected={selected() === p.id}
                aria-pressed={selected() === p.id}
                data-ribbon-item={`view:${p.id}`}
                data-view={p.id}
                data-command={command()}
                onClick={() => clickView(app, p.id)}
              />
            );
          }}
        </For>
      </div>
      <Show when={hasGraph()}>
        <div class="ws-ribbon-sep" role="separator" />
        <div class="ws-ribbon-group">
          <RibbonButton
            icon="waypoints"
            label="Graph view"
            tip={withShortcut(app, 'Graph view', graphCmd())}
            data-ribbon-item="graph"
            data-command={graphCmd()}
            onClick={(e) => ws.openView('graph', { target: (app.platform.isApple ? e.metaKey : e.ctrlKey) ? 'tab' : undefined })}
          />
        </div>
      </Show>
      <Show when={actions().length}>
        <div class="ws-ribbon-sep" role="separator" />
        <div class="ws-ribbon-group ws-ribbon-actions">
          <For each={actions()}>
            {(a) => <RibbonButton icon={a.icon} label={a.title} data-ribbon-item={`action:${a.id}`} data-ribbon={a.id} onClick={(e) => a.onClick(e)} />}
          </For>
        </div>
      </Show>
      <div class="ws-ribbon-bottom">
        <RibbonButton
          icon="settings"
          label="Manage"
          aria-haspopup="menu"
          data-ribbon-item="manage"
          data-testid="ribbon-manage"
          data-command="app:open-settings"
          onClick={openManage}
        />
      </div>
    </div>
  );
}
