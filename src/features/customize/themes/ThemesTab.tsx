import { createMemo, createResource, For, onCleanup, Show, type JSX } from 'solid-js';
import { parseLayout } from '@/core/skin/layout';
import { MOSAIC_THEME, VANILLA_NAME } from '@/core/skin/mosaic';
import type { App } from '@/core/app';
import { Button } from '@/ui/primitives/controls';
import { Icon } from '@/ui/Icon';
import { builtinThemeMeta, type Swatch, type ThemeMode } from '@/ui/themeCatalog';
import { canOpenFolder, openFolder, THEMES_DIR } from '../shared';
import type { ThemeController } from './controller';
import { themeControllerReady } from './index';
import type { CardLook } from './cardLook';
import { loadCardLooks } from './cardPreview';
import { LayoutSettings } from './LayoutSettings';
import { SOURCE_LABEL, type ThemeInfo } from './themes';

type Row = Pick<ThemeInfo, 'key' | 'name'> & Partial<ThemeInfo>;

const VANILLA_SWATCH: Partial<Record<ThemeMode, Swatch>> = {
  light: ['#eeeeeb', '#ffffff', '#1f2024', '#6c5ce7'],
  dark: ['#121315', '#1b1c1f', '#dcdde1', '#a78bfa'],
};
const VANILLA: Row = { key: '', name: VANILLA_NAME, description: 'The original Tessera look: simple panels and a violet accent.' };

const FAMILY_PREFIXES: [string, string][] = [['flexoki', 'Flexoki'], ['github', 'GitHub'], ['catppuccin', 'Catppuccin'], ['bearded', 'Bearded Arc']];
const FAMILY_ORDER = ['Tessera', 'Flexoki', 'GitHub', 'Catppuccin', 'Bearded Arc', 'Your themes', 'From Obsidian config'];

function familyOf(t: Row): string {
  if (t.source === 'vault') return 'Your themes';
  if (t.source === 'obsidian') return 'From Obsidian config';
  const id = t.key.replace(/^builtin:/, '');
  return FAMILY_PREFIXES.find(([p]) => id.startsWith(p))?.[1] ?? 'Tessera';
}

function swatchesOf(key: string): Partial<Record<ThemeMode, Swatch>> | undefined {
  if (!key) return VANILLA_SWATCH;
  return key.startsWith('builtin:') ? builtinThemeMeta(key.slice(8))?.swatch : undefined;
}

function modeLabel(swatches?: Partial<Record<ThemeMode, Swatch>>): string | undefined {
  if (!swatches) return undefined;
  const modes = Object.keys(swatches) as ThemeMode[];
  return modes.length === 2 ? 'Light and dark' : modes[0] === 'dark' ? 'Dark only' : 'Light only';
}

/** The card look drawn from a catalog swatch, shown until the theme's own tokens have been read. */
function swatchLook(sw: Swatch): CardLook {
  return { chrome: sw[0], side: sw[0], surface: sw[1], text: sw[2], muted: sw[2], accent: sw[3], border: sw[2], hues: [sw[3], sw[3], sw[3]], font: 'sans-serif', radius: 2, gap: 0 };
}

/**
 * A miniature of the app drawn with a theme's own tokens: its colors, heading font, corner radius
 * and pane gap, plus a small schematic of any signature layout the theme turns on. One half per
 * color scheme the theme defines, cut along a diagonal when there are two.
 */
function Mini(props: { theme: Row | null; swatches?: Partial<Record<ThemeMode, Swatch>> }) {
  const [looks] = createResource(
    () => [props.theme?.load ? (props.theme as ThemeInfo) : null] as const,
    ([t]) => loadCardLooks(t),
  );
  const loaded = looks;
  const layout = () => parseLayout(props.theme?.layout);
  const modes = createMemo<ThemeMode[]>(() => {
    const from = props.theme?.modes?.length ? props.theme.modes : (['light', 'dark'] as ThemeMode[]);
    return from.filter((m) => loaded()?.[m] ?? props.swatches?.[m]);
  });
  const lookOf = (m: ThemeMode): CardLook | undefined => loaded()?.[m] ?? (props.swatches?.[m] ? swatchLook(props.swatches[m]!) : undefined);
  return (
    <span
      class="cz-mini"
      classList={{ 'is-split': modes().length === 2 }}
      data-margin={layout().margin === 'notes' ? '' : undefined}
      data-band={layout().statusBar === 'readout' ? '' : undefined}
      data-dots={layout().folderColor === 'on' ? '' : undefined}
      data-focus={layout().focusTile === 'on' ? '' : undefined}
      aria-hidden="true"
    >
      <Show when={modes().length} fallback={<span class="cz-mini-unknown">Custom colors</span>}>
        <For each={modes()}>
          {(mode) => {
            const l = () => lookOf(mode)!;
            return (
              <span
                class="cz-swatch-half"
                data-mode={mode}
                data-tiles={l().gap > 0 ? '' : undefined}
                style={{
                  '--sw-chrome': l().chrome,
                  '--sw-side': l().side,
                  '--sw-surface': l().surface,
                  '--sw-text': l().text,
                  '--sw-muted': l().muted,
                  '--sw-accent': l().accent,
                  '--sw-border': l().border,
                  '--sw-h1': l().hues[0],
                  '--sw-h2': l().hues[1],
                  '--sw-h3': l().hues[2],
                  '--sw-font': l().font,
                  '--sw-radius': `${l().radius}px`,
                  '--sw-gap': `${l().gap}px`,
                }}
              >
                <span class="cz-mini-side"><i /><i /><i /></span>
                <span class="cz-mini-page">
                  <b>Aa</b>
                  <i /><i /><i />
                  <u />
                </span>
                <span class="cz-mini-margin"><i /><i /></span>
                <span class="cz-mini-band"><i /><i /><i /></span>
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
  return <WithController app={props.app}>{(c) => <LayoutSettings c={c} app={props.app} />}</WithController>;
}

function ThemePickerView(props: { app: App; c: ThemeController }) {
  const c = props.c;
  // The preview is app-wide, so it must end with this view however the dialog closes.
  onCleanup(() => c.preview(null));
  const rows = createMemo<Row[]>(() => {
    const themes: readonly Row[] = c.themes();
    const mosaic = themes.findIndex((t) => t.key === MOSAIC_THEME);
    return themes.toSpliced(mosaic + 1, 0, VANILLA);
  });
  const groups = createMemo(() => {
    const by = new Map<string, Row[]>();
    for (const t of rows()) {
      const f = familyOf(t);
      by.set(f, [...(by.get(f) ?? []), t]);
    }
    return [...by].sort((a, b) => FAMILY_ORDER.indexOf(a[0]) - FAMILY_ORDER.indexOf(b[0]));
  });
  const detail = (t: Row) => [t.description, t.author && `by ${t.author}`, t.version && `v${t.version}`].filter(Boolean).join(' · ');
  // Preview layout changes move cards under a resting pointer. Ignore those synthetic crossings.
  let rest = { x: -1, y: -1 };
  let shown: string | null = null;
  const show = (key: string | null) => {
    if (shown === key) return;
    shown = key;
    c.preview(key);
  };
  const move = (e: PointerEvent) => {
    if (e.pointerType !== 'mouse' || (e.clientX === rest.x && e.clientY === rest.y)) return;
    rest = { x: e.clientX, y: e.clientY };
    const card = (e.target as Element).closest<HTMLElement>('.cz-item');
    show(card?.dataset.themeKey ?? null);
  };
  const leave = (e: PointerEvent) => {
    if (e.pointerType === 'mouse' && e.clientX === rest.x && e.clientY === rest.y) return;
    show(null);
  };
  const blur = () => show(null);
  window.addEventListener('blur', blur);
  onCleanup(() => window.removeEventListener('blur', blur));
  return (
    <div class="cz-picker" data-anchor="themes" onPointerMove={move} onPointerLeave={leave} onPointerCancel={blur}>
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
                  <div class="cz-item" role="listitem" classList={{ 'is-active': c.active() === t.key }} data-theme-key={t.key}>
                    <button type="button" class="cz-card" aria-label={`Use theme ${t.name}`} aria-pressed={c.active() === t.key} onClick={() => c.apply(t.key)}>
                      <Mini theme={t.key ? t : null} swatches={swatchesOf(t.key)} />
                      <span class="cz-card-head">
                        <span class="cz-card-name">{t.name}</span>
                        <Show when={c.active() === t.key}>
                          <span class="cz-active">
                            <Icon name="check" size={14} /> In use
                          </span>
                        </Show>
                      </span>
                      <span class="cz-card-meta">
                        <Show when={t.key === MOSAIC_THEME}>
                          <span class="cz-badge">Default</span>
                        </Show>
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
