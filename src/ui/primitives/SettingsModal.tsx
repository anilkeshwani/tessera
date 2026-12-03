import { createMemo, createSignal, ErrorBoundary, For, Show, type Accessor } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import type { SettingsTab } from '../api';
import { Icon } from '../Icon';

/** Settings dialog: a left nav of registered tabs and the selected tab's content. */
export function SettingsView(props: { tabs: Accessor<SettingsTab[]>; initial?: string; close: () => void; mobile: boolean }) {
  const sorted = createMemo(() => [...props.tabs()].sort((a, b) => (a.order ?? 100) - (b.order ?? 100) || a.title.localeCompare(b.title)));
  const options = () => sorted().filter((t) => (t.section ?? 'options') === 'options');
  const features = () => sorted().filter((t) => t.section === 'features');
  const [current, setCurrent] = createSignal<string | null>(props.initial ?? (props.mobile ? null : sorted()[0]?.id ?? null));
  const tab = () => sorted().find((t) => t.id === current()) ?? null;

  const NavItem = (p: { t: SettingsTab }) => (
    <button
      type="button"
      class="settings-nav-item"
      classList={{ 'is-active': current() === p.t.id }}
      onClick={() => setCurrent(p.t.id)}
      data-tab={p.t.id}
    >
      <Show when={p.t.icon}>
        <Icon name={p.t.icon!} size={16} />
      </Show>
      <span>{p.t.title}</span>
      <Show when={props.mobile}>
        <Icon name="chevron-right" size={16} class="settings-nav-more" />
      </Show>
    </button>
  );

  return (
    <div class="settings" classList={{ 'has-detail': !!tab() }}>
      <nav class="settings-nav" aria-label="Settings sections">
        <div class="settings-nav-head">
          <span>Settings</span>
          <Show when={props.mobile}>
            <button type="button" class="icon-btn" aria-label="Close settings" onClick={props.close}>
              <Icon name="x" size={18} />
            </button>
          </Show>
        </div>
        <div class="settings-nav-group">
          <For each={options()}>{(t) => <NavItem t={t} />}</For>
        </div>
        <Show when={features().length}>
          <div class="settings-nav-label">Features</div>
          <div class="settings-nav-group">
            <For each={features()}>{(t) => <NavItem t={t} />}</For>
          </div>
        </Show>
      </nav>
      <section class="settings-content">
        <Show when={tab()} keyed>
          {(t) => (
            <>
              <header class="settings-content-head">
                <Show when={props.mobile}>
                  <button type="button" class="icon-btn" aria-label="Back" onClick={() => setCurrent(null)}>
                    <Icon name="chevron-left" size={20} />
                  </button>
                </Show>
                <h2>{t.title}</h2>
                <Show when={!props.mobile}>
                  <button type="button" class="icon-btn settings-close" aria-label="Close settings" onClick={props.close}>
                    <Icon name="x" size={16} />
                  </button>
                </Show>
              </header>
              <div class="settings-content-body">
                <ErrorBoundary fallback={(err) => <p class="settings-error">This tab failed to load: {String(err)}</p>}>
                  <Dynamic component={t.component} />
                </ErrorBoundary>
              </div>
            </>
          )}
        </Show>
      </section>
    </div>
  );
}
