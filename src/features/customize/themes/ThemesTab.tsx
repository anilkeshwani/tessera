import { For, Show } from 'solid-js';
import type { App } from '@/core/app';
import { Button, SettingHeading, SettingRow } from '@/ui/primitives/controls';
import { Icon } from '@/ui/Icon';
import { canOpenFolder, openFolder, THEMES_DIR } from '../shared';
import { builtinThemeMeta } from '@/ui/themeCatalog';
import { themeController } from './controller';
import { SOURCE_LABEL, type ThemeInfo } from './themes';

function Swatch(props: { themeKey: string }) {
  const meta = () => (props.themeKey.startsWith('builtin:') ? builtinThemeMeta(props.themeKey.slice(8)) : undefined);
  return (
    <Show when={meta()}>
      {(m) => (
        <span class="cz-swatch" data-modes={m().modes.join(',')} aria-hidden="true">
          <For each={m().modes}>
            {(mode) => {
              const [chrome, surface, text, accent] = m().swatch[mode]!;
              return (
                <span class="cz-swatch-half" style={{ background: chrome }}>
                  <span class="cz-swatch-surface" style={{ background: surface }}>
                    <i style={{ background: text }} />
                    <i style={{ background: accent }} />
                  </span>
                </span>
              );
            }}
          </For>
        </span>
      )}
    </Show>
  );
}

export default function ThemesTab(props: { app: App }) {
  const c = themeController(props.app)!;
  const rows = (): (Pick<ThemeInfo, 'key' | 'name'> & Partial<ThemeInfo>)[] => [
    { key: '', name: 'Default', description: 'The standard Tessera look.' },
    ...c.themes(),
  ];
  const detail = (t: Partial<ThemeInfo>) => [t.description, t.author && `by ${t.author}`, t.version && `v${t.version}`].filter(Boolean).join(' · ');
  const hover = (key: string | null) => (e: PointerEvent) => {
    if (e.pointerType === 'mouse') c.preview(key);
  };
  return (
    <div class="settings-tab cz-tab">
      <SettingHeading>Themes</SettingHeading>
      <p class="settings-muted cz-intro">
        A theme overrides the color and font variables. Hover a theme to preview it, then choose it to keep it. Add your own as <code>{THEMES_DIR}/Name/theme.css</code> or <code>{THEMES_DIR}/Name.css</code>.
      </p>
      <div class="cz-toolbar">
        <Button icon="refresh-cw" onClick={() => void c.reload().then(() => props.app.ui.notice('Themes reloaded'))}>Reload themes</Button>
        <Show when={canOpenFolder(props.app)}>
          <Button icon="folder-open" onClick={() => void openFolder(props.app, THEMES_DIR)}>Open themes folder</Button>
        </Show>
      </div>
      <div class="cz-list" role="list" onPointerLeave={() => c.preview(null)}>
        <For each={rows()}>
          {(t) => (
            <div class="cz-item" role="listitem" classList={{ 'is-active': c.active() === t.key }} data-theme-key={t.key} onPointerEnter={hover(t.key)} onPointerLeave={hover(null)}>
              <SettingRow
                name={
                  <>
                    <Swatch themeKey={t.key} />
                    {t.name}
                    <Show when={t.source}>
                      <span class="cz-badge">{SOURCE_LABEL[t.source!]}</span>
                    </Show>
                  </>
                }
                description={detail(t)}
              >
                <Show
                  when={c.active() !== t.key}
                  fallback={
                    <span class="cz-active">
                      <Icon name="check" size={14} /> In use
                    </span>
                  }
                >
                  <Button variant="primary" aria-label={`Use theme ${t.name}`} onClick={() => c.apply(t.key)}>Use</Button>
                </Show>
              </SettingRow>
            </div>
          )}
        </For>
      </div>
    </div>
  );
}
