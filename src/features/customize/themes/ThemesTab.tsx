import { createMemo, createResource, For, onCleanup, Show, type JSX } from 'solid-js';
import type { App } from '@/core/app';
import { Button } from '@/ui/primitives/controls';
import { Icon } from '@/ui/Icon';
import { builtinThemeMeta, type Swatch, type ThemeMode } from '@/ui/themeCatalog';
import { canOpenFolder, openFolder, THEMES_DIR } from '../shared';
import type { ThemeController } from './controller';
import { themeControllerReady } from './index';
import { LayoutSettings } from './LayoutSettings';
import { SOURCE_LABEL, type ThemeInfo } from './themes';

type Row = Pick<ThemeInfo, 'key' | 'name'> & Partial<ThemeInfo>;

const DEFAULT_SWATCH: Partial<Record<ThemeMode, Swatch>> = {
  light: ['#eeeeeb', '#ffffff', '#1f2024', '#6c5ce7'],
  dark: ['#121315', '#1b1c1f', '#dcdde1', '#a78bfa'],
};

const FAMILY_PREFIXES: [string, string][] = [['flexoki', 'Flexoki'], ['github', 'GitHub'], ['catppuccin', 'Catppuccin'], ['bearded', 'Bearded Arc']];
const FAMILY_ORDER = ['Tessera', 'Flexoki', 'GitHub', 'Catppuccin', 'Bearded Arc', 'Your themes', 'From Obsidian config'];

function familyOf(t: Row): string {
  if (t.source === 'vault') return 'Your themes';
  if (t.source === 'obsidian') return 'From Obsidian config';
  const id = t.key.replace(/^builtin:/, '');
  return FAMILY_PREFIXES.find(([p]) => id.startsWith(p))?.[1] ?? 'Tessera';
}

function swatchesOf(key: string): Partial<Record<ThemeMode, Swatch>> | undefined {
  if (!key) return DEFAULT_SWATCH;
  return key.startsWith('builtin:') ? builtinThemeMeta(key.slice(8))?.swatch : undefined;
}

function modeLabel(swatches?: Partial<Record<ThemeMode, Swatch>>): string | undefined {
  if (!swatches) return undefined;
  const modes = Object.keys(swatches) as ThemeMode[];
  return modes.length === 2 ? 'Light and dark' : modes[0] === 'dark' ? 'Dark only' : 'Light only';
}

/** A miniature of the app drawn with a theme's own colors: sidebar, page, heading, text lines and an accent chip. */
function Mini(props: { swatches?: Partial<Record<ThemeMode, Swatch>> }) {
  const modes = () => (['light', 'dark'] as ThemeMode[]).filter((m) => props.swatches?.[m]);
  return (
    <span class="cz-mini" classList={{ 'is-split': modes().length === 2 }} aria-hidden="true">
      <Show when={modes().length} fallback={<span class="cz-mini-unknown">Custom colors</span>}>
        <For each={modes()}>
          {(mode) => {
            const sw = () => props.swatches![mode]!;
            return (
              <span class="cz-swatch-half" data-mode={mode} style={{ '--sw-chrome': sw()[0], '--sw-surface': sw()[1], '--sw-text': sw()[2], '--sw-accent': sw()[3] }}>
                <span class="cz-mini-side"><i /><i /><i /></span>
                <span class="cz-mini-page">
                  <b />
                  <i /><i /><i />
                  <u />
                </span>
              </span>
            );
          }}
        </For>
      </Show>
    </span>
  );
}

/** Waits for the theme controller chunk, which loads right after startup. */
function WithController(props: { app: App; children: (c: ThemeController) => JSX.Element }) {
  const [c] = createResource(() => themeControllerReady(props.app));
  return <Show when={c()}>{(ctl) => props.children(ctl())}</Show>;
}

/** The theme picker: cards grouped by family, hover to preview, click to keep. */
export function ThemePicker(props: { app: App }) {
  return <WithController app={props.app}>{(c) => <ThemePickerView app={props.app} c={c} />}</WithController>;
}

/** The layout options, with the active theme's values as defaults. */
export function ThemeLayout(props: { app: App }) {
  return <WithController app={props.app}>{(c) => <LayoutSettings c={c} />}</WithController>;
}

function ThemePickerView(props: { app: App; c: ThemeController }) {
  const c = props.c;
  // The preview is app-wide, so it must end with this view however the dialog closes.
  onCleanup(() => c.preview(null));
  const rows = createMemo<Row[]>(() => [{ key: '', name: 'Default', description: 'The standard Tessera look.' }, ...c.themes()]);
  const groups = createMemo(() => {
    const by = new Map<string, Row[]>();
    for (const t of rows()) {
      const f = familyOf(t);
      by.set(f, [...(by.get(f) ?? []), t]);
    }
    return [...by].sort((a, b) => FAMILY_ORDER.indexOf(a[0]) - FAMILY_ORDER.indexOf(b[0]));
  });
  const detail = (t: Row) => [t.description, t.author && `by ${t.author}`, t.version && `v${t.version}`].filter(Boolean).join(' · ');
  const hover = (key: string | null) => (e: PointerEvent) => {
    if (e.pointerType === 'mouse') c.preview(key);
  };
  return (
    <div class="cz-picker" data-anchor="themes" onPointerLeave={() => c.preview(null)} onPointerCancel={() => c.preview(null)}>
      <p class="settings-muted cz-intro">
        Hover a theme to preview it, then click to keep it. Add your own as <code>{THEMES_DIR}/Name/theme.css</code> or <code>{THEMES_DIR}/Name.css</code>.
      </p>
      <div class="cz-toolbar">
        <Button icon="refresh-cw" onClick={() => void c.reload().then(() => props.app.ui.notice('Themes reloaded'))}>Reload themes</Button>
        <Show when={canOpenFolder(props.app)}>
          <Button icon="folder-open" onClick={() => void openFolder(props.app, THEMES_DIR)}>Open themes folder</Button>
        </Show>
      </div>
      <For each={groups()}>
        {([family, themes]) => (
          <section class="cz-family" aria-label={family}>
            <h4 class="cz-family-title">{family}</h4>
            <div class="cz-grid" role="list">
              <For each={themes}>
                {(t) => (
                  <div class="cz-item" role="listitem" classList={{ 'is-active': c.active() === t.key }} data-theme-key={t.key} onPointerEnter={hover(t.key)} onPointerLeave={hover(null)}>
                    <button type="button" class="cz-card" aria-label={`Use theme ${t.name}`} aria-pressed={c.active() === t.key} onClick={() => c.apply(t.key)}>
                      <Mini swatches={swatchesOf(t.key)} />
                      <span class="cz-card-head">
                        <span class="cz-card-name">{t.name}</span>
                        <Show when={c.active() === t.key}>
                          <span class="cz-active">
                            <Icon name="check" size={14} /> In use
                          </span>
                        </Show>
                      </span>
                      <span class="cz-card-meta">
                        <Show when={t.source && t.source !== 'builtin'}>
                          <span class="cz-badge">{SOURCE_LABEL[t.source!]}</span>
                        </Show>
                        <Show when={modeLabel(swatchesOf(t.key))}>{(m) => <span class="cz-card-modes">{m()}</span>}</Show>
                      </span>
                      <span class="cz-card-desc">{detail(t)}</span>
                    </button>
                  </div>
                )}
              </For>
            </div>
          </section>
        )}
      </For>
    </div>
  );
}

export default function ThemesTab(props: { app: App }) {
  return (
    <div class="settings-tab cz-tab">
      <ThemePicker app={props.app} />
      <ThemeLayout app={props.app} />
    </div>
  );
}
