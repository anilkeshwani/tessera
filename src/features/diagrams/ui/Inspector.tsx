import { createEffect, createMemo, createSignal, For, Show, type JSX } from 'solid-js';
import type { App } from '@/core/app';
import { fontFaces } from '../frameAssets';
import { ld, NEUTRALS, PALETTES, schemeColor, skinOf, type Skin } from '../presets';
import type { DiagramSession } from '../session';
import { DgIcon } from './icons';
import { DiagramStyleGroup } from './DiagramStyleGroup';

type Patch = Record<string, string | null>;

/**
 * The style inspector. It shows only what applies to the selection: shapes get fill, line and
 * text; connectors get routing, ends and line; nothing selected gets the design presets. Each
 * change is one undo step in the editor.
 */
export function Inspector(props: { app: App; session: DiagramSession; onClose: () => void }) {
  const s = props.session;
  const sel = s.selection;
  const skin = createMemo<Skin>(() => skinOf(props.app.settings.store.appearance.themeName));
  const style = () => sel().style;
  const apply = (patch: Patch) => void s.engine.call('setStyles', patch);
  const action = (name: string) => void s.engine.call('action', name);
  const [page, setPage] = createSignal({ grid: false, pageView: false });
  const readPage = () =>
    void s.engine
      .call('actionState', ['grid', 'pageView'])
      .then((st) => setPage({ grid: !!st.grid?.selected, pageView: !!st.pageView?.selected }))
      .catch(() => {});
  createEffect(() => {
    if (sel().count === 0) readPage();
  });
  const toggle = (name: 'grid' | 'pageView') =>
    void s.engine.call('action', name).then(readPage, () => {});
  const hasVertices = () => sel().vertices > 0;
  const hasEdges = () => sel().edges > 0;
  const gradientOn = () => !!style().gradientColor && style().gradientColor !== 'none' && !sel().mixed.includes('gradientColor');
  const hasRectangleBorders = () => {
    const selection = sel();
    // The frame compares the resolved styles of at most 200 selected cells.
    return selection.vertices === selection.count && selection.count <= 200 &&
      !selection.text && !selection.containers && !selection.tables &&
      (selection.shape === 'rectangle' || selection.shape === 'partialRectangle') &&
      !selection.mixed.includes('shape');
  };
  const mixedBorders = () => sel().shape === 'partialRectangle' && sel().count > 1
    ? SIDES.filter((side) => sel().mixed.includes(side) || style()[side] === undefined)
    : [];
  const borderOn = (side: string) => !mixedBorders().includes(side) &&
    (sel().shape !== 'partialRectangle' || style()[side] !== '0');
  const toggleBorder = (side: string) => {
    const on = !borderOn(side);
    const allOn = on && SIDES.every((key) => key === side || borderOn(key));
    const patch: Patch = { shape: allOn ? null : 'partialRectangle' };
    for (const key of SIDES) {
      if (allOn) patch[key] = null;
      else if (key === side) patch[key] = on ? '1' : '0';
      else if (!mixedBorders().includes(key)) patch[key] = borderOn(key) ? '1' : '0';
    }
    apply(patch);
  };
  const fonts = createMemo(() => {
    skin();
    const css = getComputedStyle(s.engine.element.parentElement ?? document.body);
    const themeFonts = ['--font-interface', '--font-text', '--font-heading', '--font-mono'].map((token) =>
      css.getPropertyValue(token).split(',').map((family) => family.trim().replace(/^["']|["']$/g, ''))
        .find((family) => family && !/^(?:-|ui-|BlinkMacSystemFont$|system-ui$|sans-serif$|serif$|monospace$)/i.test(family)),
    );
    return [...new Set([...themeFonts, 'Helvetica', 'Georgia', 'Courier New', 'Verdana'].filter((family): family is string => !!family))];
  });
  const chooseFont = (family: string) => {
    apply({ fontFamily: family || null });
    if (family) void fontFaces(family).then((faces) => {
      if (faces.length) return s.engine.call('addFonts', faces);
    }).catch(() => {});
  };
  const title = () => {
    const n = sel();
    if (!n.count) return 'Diagram';
    if (n.edges && !n.vertices) return n.edges === 1 ? 'Connector' : `${n.edges} connectors`;
    if (n.count === 1) return n.text ? 'Text' : n.image ? 'Image' : n.tables ? 'Table' : n.containers ? 'Container' : 'Shape';
    return `${n.count} items`;
  };

  return (
    <aside class="dg-panel dg-inspector dg-float" aria-label="Style">
      <div class="dg-panel-head">
        <span class="dg-panel-title">{title()}</span>
        <button type="button" class="dg-icon-btn" aria-label="Close style panel" onClick={() => props.onClose()}>
          <DgIcon name="close" size={16} />
        </button>
      </div>
      <div class="dg-panel-body">
        <Show when={sel().count === 0}>
          <Group label="Design">
            <div class="dg-presets">
              <For each={(skin(), s.presets())}>
                {(p) => (
                  <button
                    type="button"
                    class="dg-preset"
                    classList={{ 'is-on': s.preset() === p.id }}
                    aria-pressed={s.preset() === p.id}
                    aria-label={`${p.name} preset`}
                    data-tip={`New shapes use the ${p.name.toLowerCase()} look`}
                    onClick={() => s.applyPreset(p.id)}
                  >
                    <PresetSample vertex={p.vertex} edge={p.edge} />
                    <span>{p.name}</span>
                  </button>
                )}
              </For>
            </div>
            <p class="dg-hint">New shapes and connectors take this look. Select shapes to restyle them.</p>
          </Group>
          <Group label="Page">
            <div class="dg-row">
              <ToggleChip icon="grid" label="Grid" pressed={page().grid} onClick={() => toggle('grid')} />
              <ToggleChip icon="ruler" label="Page view" pressed={page().pageView} onClick={() => toggle('pageView')} />
            </div>
            <button type="button" class="dg-link-btn" onClick={() => void props.app.commands.execute('diagrams:page-setup')}>Page setup…</button>
          </Group>
          <DiagramStyleGroup session={s} />
        </Show>

        <Show when={hasVertices()}>
          <Group label="Fill">
            <Swatches skin={skin()} value={style().fillColor} tint onPick={(c) => apply({ fillColor: c })} />
            <Show when={!hasEdges() && !sel().text && !sel().image}>
              <div class="dg-row">
                <ToggleChip icon="gradient" label="Gradient" pressed={gradientOn()} onClick={() => apply({ gradientColor: gradientOn() ? 'none' : 'default' })} />
                <Show when={gradientOn()}>
                  <StyleSelect label="Gradient direction" value={style().gradientDirection || 'south'} options={GRADIENT_DIRECTIONS} onPick={(v) => apply({ gradientDirection: v })} />
                </Show>
              </div>
              <Show when={gradientOn()}>
                <Swatches label="Gradient color" skin={skin()} value={style().gradientColor} tint onPick={(c) => apply({ gradientColor: c })} />
              </Show>
            </Show>
          </Group>
          <Group label="Line">
            <Swatches skin={skin()} value={style().strokeColor} onPick={(c) => apply({ strokeColor: c })} />
            <div class="dg-row">
              <Segmented
                label="Line pattern"
                value={style().dashed === '1' ? (style().dashPattern === '1 2' ? 'dotted' : 'dashed') : 'solid'}
                options={[['solid', 'solid'], ['dashed', 'dashed'], ['dotted', 'dotted']]}
                onPick={(v) => apply(v === 'solid' ? { dashed: null, dashPattern: null } : { dashed: '1', dashPattern: v === 'dotted' ? '1 2' : null })}
              />
              <NumberField label="Width" value={style().strokeWidth ?? '1'} min={0} max={20} step={0.5} onChange={(v) => apply({ strokeWidth: v })} />
            </div>
            <Show when={hasRectangleBorders()}>
              <div class="dg-row">
                <Segmented
                  label="Borders"
                  multi
                  value={SIDES.filter(borderOn)}
                  mixed={mixedBorders()}
                  options={SIDES.map((side) => [side, `border${side[0].toUpperCase()}${side.slice(1)}`])}
                  onPick={toggleBorder}
                />
              </div>
            </Show>
          </Group>
          <Group label="Text">
            <Swatches skin={skin()} value={style().fontColor} onPick={(c) => apply({ fontColor: c })} compact />
            <div class="dg-row">
              <StyleSelect
                label="Font family"
                value={sel().mixed.includes('fontFamily') ? null : style().fontFamily ?? ''}
                options={fontOptions(fonts(), style().fontFamily)}
                onPick={chooseFont}
              />
            </div>
            <div class="dg-row">
              <Segmented
                label="Text style"
                multi
                value={fontFlags(style().fontStyle)}
                options={[['bold', 'bold'], ['italic', 'italic'], ['underline', 'underline']]}
                onPick={(v) => void props.session.engine.call('toggleFontStyle', v as 'bold' | 'italic' | 'underline')}
              />
              <NumberField label="Size" value={style().fontSize ?? '12'} min={4} max={200} step={1} onChange={(v) => apply({ fontSize: v })} />
            </div>
            <div class="dg-row">
              <Segmented
                label="Horizontal alignment"
                value={style().align ?? 'center'}
                options={[['left', 'textLeft'], ['center', 'textCenter'], ['right', 'textRight']]}
                onPick={(v) => apply({ align: v })}
              />
              <Segmented
                label="Vertical alignment"
                value={sel().mixed.includes('verticalAlign') ? '' : style().verticalAlign ?? 'middle'}
                options={[['top', 'alignTop'], ['middle', 'alignMiddle'], ['bottom', 'alignBottom']]}
                onPick={(v) => apply({ verticalAlign: v })}
              />
            </div>
            <details class="dg-disclosure">
              <summary class="dg-chip" data-tip="Text spacing"><DgIcon name="spacing" size={15} />Spacing</summary>
              <div class="dg-spacing">
                <For each={SPACING}>
                  {([key, label, fallback]) => (
                    <NumberField label={label} value={sel().mixed.includes(key) ? '' : style()[key] ?? fallback} min={-999} max={999} step={1} onChange={(v) => apply({ [key]: v })} />
                  )}
                </For>
              </div>
            </details>
          </Group>
        </Show>

        <Show when={sel().count > 0}>
          <Group label="Effects">
            <div class="dg-row">
              <ToggleChip icon="rounded" label="Rounded" pressed={style().rounded === '1'} onClick={() => apply({ rounded: style().rounded === '1' ? '0' : '1' })} />
              <ToggleChip icon="shadow" label="Shadow" pressed={style().shadow === '1'} onClick={() => apply({ shadow: style().shadow === '1' ? null : '1' })} />
              <ToggleChip icon="sketch" label="Sketch" pressed={style().sketch === '1'} onClick={() => apply(style().sketch === '1' ? { sketch: null, curveFitting: null, jiggle: null } : { sketch: '1', curveFitting: '1', jiggle: '2' })} />
              <Show when={hasVertices() && !hasEdges()}>
                <ToggleChip icon="glass" label="Glass" pressed={style().glass === '1'} onClick={() => apply({ glass: style().glass === '1' ? '0' : '1' })} />
              </Show>
            </div>
            <OpacitySlider label="Opacity" value={style().opacity} onChange={(v) => apply({ opacity: v })} />
            <Show when={hasVertices()}>
              <OpacitySlider label="Fill opacity" value={style().fillOpacity} onChange={(v) => apply({ fillOpacity: v })} />
            </Show>
            <OpacitySlider label="Stroke opacity" value={style().strokeOpacity} onChange={(v) => apply({ strokeOpacity: v })} />
          </Group>
        </Show>

        <Show when={hasEdges()}>
          <Group label="Connector">
            <Segmented
              label="Connector routing"
              value={sel().mixed.some((key) => ['edgeStyle', 'curved', 'elbow'].includes(key)) ? '' : routeOf(style())}
              options={[['straight', 'routeStraight'], ['orthogonal', 'routeOrthogonal'], ['elbow', 'routeElbow'], ['curved', 'routeCurved']]}
              onPick={(v) => apply(ROUTES[v])}
            />
            <div class="dg-row">
              <Show when={routeOf(style()) === 'elbow'}>
                <StyleSelect label="Elbow direction" value={style().elbow === 'vertical' ? 'vertical' : ''} options={ELBOW_DIRECTIONS} onPick={(v) => apply({ elbow: v || null })} />
              </Show>
              <StyleSelect label="Line jumps" value={sel().mixed.includes('jumpStyle') ? null : style().jumpStyle ?? 'none'} options={JUMP_STYLES} onPick={(v) => apply({ jumpStyle: v })} />
            </div>
            <Swatches skin={skin()} value={style().strokeColor} onPick={(c) => apply({ strokeColor: c })} />
            <div class="dg-row">
              <For each={['start', 'end'] as const}>
                {(end) => (
                  <ArrowPicker
                    end={end}
                    arrow={style()[`${end}Arrow`] ?? 'none'}
                    fill={style()[`${end}Fill`]}
                    mixed={sel().mixed.some((key) => key === `${end}Arrow` || key === `${end}Fill`)}
                    onPick={(arrow, fill) => apply({ [`${end}Arrow`]: arrow, [`${end}Fill`]: fill })}
                  />
                )}
              </For>
            </div>
            <div class="dg-row">
              <Segmented
                label="Line pattern"
                value={style().dashed === '1' ? (style().dashPattern === '1 2' ? 'dotted' : 'dashed') : 'solid'}
                options={[['solid', 'solid'], ['dashed', 'dashed'], ['dotted', 'dotted']]}
                onPick={(v) => apply(v === 'solid' ? { dashed: null, dashPattern: null } : { dashed: '1', dashPattern: v === 'dotted' ? '1 2' : null })}
              />
              <NumberField label="Width" value={style().strokeWidth ?? '1'} min={0.5} max={20} step={0.5} onChange={(v) => apply({ strokeWidth: v })} />
            </div>
          </Group>
        </Show>

        <Show when={sel().count > 0}>
          <Group label="Arrange">
            <Show when={sel().count > 1}>
              <div class="dg-row dg-row-icons">
                <For each={[['alignLeft', 'left'], ['alignCenter', 'center'], ['alignRight', 'right'], ['alignTop', 'top'], ['alignMiddle', 'middle'], ['alignBottom', 'bottom']] as const}>
                  {([icon, mode]) => <IconButton icon={icon} label={`Align ${mode}`} onClick={() => void s.engine.call('align', mode)} />}
                </For>
              </div>
              <div class="dg-row dg-row-icons">
                <IconButton icon="distributeH" label="Distribute horizontally" onClick={() => void s.engine.call('distribute', true)} />
                <IconButton icon="distributeV" label="Distribute vertically" onClick={() => void s.engine.call('distribute', false)} />
                <IconButton icon="group" label="Group" onClick={() => action('group')} />
                <IconButton icon="ungroup" label="Ungroup" onClick={() => action('ungroup')} />
              </div>
            </Show>
            <div class="dg-row dg-row-icons">
              <IconButton icon="front" label="Bring to front" onClick={() => action('toFront')} />
              <IconButton icon="back" label="Send to back" onClick={() => action('toBack')} />
              <IconButton icon="duplicate" label="Duplicate" onClick={() => action('duplicate')} />
              <IconButton icon={sel().locked ? 'unlock' : 'lock'} label={sel().locked ? 'Unlock' : 'Lock'} onClick={() => action('lockUnlock')} />
              <IconButton icon="trash" label="Delete" onClick={() => action('delete')} />
            </div>
          </Group>
          <Group label="Link">
            <LinkField value={sel().link ?? ''} onCommit={(v) => void s.engine.call('setLink', v || null)} />
          </Group>
        </Show>
      </div>
    </aside>
  );
}

function Group(props: { label: string; children: JSX.Element }) {
  return (
    <section class="dg-group">
      <h3 class="dg-group-label">{props.label}</h3>
      {props.children}
    </section>
  );
}

function Swatches(props: { skin: Skin; value: string | undefined; onPick: (c: string | null) => void; label?: string; tint?: boolean; compact?: boolean }) {
  let picker!: HTMLInputElement;
  const dark = () => document.body.classList.contains('theme-dark') || document.documentElement.classList.contains('theme-dark');
  const current = () => (props.value ?? '').toLowerCase().replace(/\s+/g, ' ');
  const colors = () => [
    ...PALETTES[props.skin].map((p) => ({ name: p.name, pair: props.tint ? p.tint : p.ink })),
    ...(props.compact ? [] : NEUTRALS.map((n) => ({ name: n.name, pair: n.pair }))),
  ];
  const isOn = (pair: [string, string]) => current() === ld(pair).toLowerCase() || current() === pair[0].toLowerCase();
  const shown = () => schemeColor(props.value, dark()) ?? '';
  return (
    <div class="dg-swatches" role="radiogroup" aria-label={props.label}>
      <button type="button" class="dg-swatch dg-swatch-none" role="radio" aria-checked={current() === 'none'} aria-label="None" data-tip="None" onClick={() => props.onPick('none')}>
        <DgIcon name="swatchNone" size={18} />
      </button>
      <For each={colors()}>
        {(c) => (
          <button
            type="button"
            class="dg-swatch"
            role="radio"
            aria-checked={isOn(c.pair)}
            aria-label={c.name}
            data-tip={c.name}
            style={{ '--dg-swatch': dark() ? c.pair[1] : c.pair[0] }}
            onClick={() => props.onPick(ld(c.pair))}
          />
        )}
      </For>
      <button type="button" class="dg-swatch dg-swatch-custom" aria-label="Custom color" data-tip="Custom color" onClick={() => picker.click()}>
        <DgIcon name="dropper" size={14} />
        <input
          ref={picker}
          type="color"
          tabIndex={-1}
          value={/^#[0-9a-f]{6}$/i.test(shown()) ? shown() : '#888888'}
          onChange={(e) => props.onPick(e.currentTarget.value)}
        />
      </button>
    </div>
  );
}

/** A small drawing of two shapes and a connector in a preset's colors, both schemes through CSS. */
/** A three-shape miniature of a preset: a labeled shape, a connector and two more shapes. */
function PresetSample(props: { vertex: Record<string, string>; edge: Record<string, string> }) {
  const dark = () => document.body.classList.contains('theme-dark') || document.documentElement.classList.contains('theme-dark');
  const c = (v: string | undefined, fallback: string) => (v && v !== 'none' ? schemeColor(v, dark()) ?? fallback : fallback);
  const fill = () => c(props.vertex.fillColor, 'transparent');
  const stroke = () => (props.vertex.strokeColor === 'none' ? fill() : c(props.vertex.strokeColor, 'currentColor'));
  const r = () => (props.vertex.rounded === '1' ? Math.min(6, Number(props.vertex.arcSize ?? 10) / 3) : 0);
  const line = () => c(props.edge.strokeColor, 'currentColor');
  const dash = () => (props.vertex.dashed === '1' ? '3 2' : undefined);
  const box = (x: number, y: number, w: number, h: number) => (
    <rect x={x} y={y} width={w} height={h} rx={r()} fill={fill()} stroke={stroke()} stroke-width="1.25" stroke-dasharray={dash()} />
  );
  return (
    <svg class="dg-preset-sample" viewBox="0 0 96 48" width="96" height="48" aria-hidden="true">
      <path d="M42 15h14M70 25v4" stroke={line()} stroke-width="1.25" fill="none" />
      <path d="M55 12 60 15l-5 3Z M67 28l3 5 3-5Z" fill={line()} />
      {box(4.5, 4.5, 37, 21)}
      {box(60.5, 6.5, 30, 17)}
      {box(55.5, 33.5, 30, 11)}
      <text x="23" y="18.5" text-anchor="middle" font-size="9.5" font-weight={props.vertex.fontStyle === '1' ? '700' : '500'} fill={c(props.vertex.fontColor, 'currentColor')} style={{ 'font-family': props.vertex.fontFamily }}>
        Aa
      </text>
    </svg>
  );
}

function Segmented(props: { label: string; value: string | string[]; options: [string, string][]; onPick: (v: string) => void; multi?: boolean; mixed?: string[] }) {
  const on = (v: string) => (Array.isArray(props.value) ? props.value.includes(v) : props.value === v);
  return (
    <div class="dg-seg" role={props.multi ? 'group' : 'radiogroup'} aria-label={props.label}>
      <For each={props.options}>
        {([v, icon]) => (
          <button
            type="button"
            class="dg-seg-btn"
            classList={{ 'is-on': on(v) }}
            role={props.multi ? undefined : 'radio'}
            aria-pressed={props.multi ? (props.mixed?.includes(v) ? 'mixed' : on(v)) : undefined}
            aria-checked={props.multi ? undefined : on(v)}
            aria-label={`${props.label}: ${v}`}
            data-tip={v[0].toUpperCase() + v.slice(1)}
            onClick={() => props.onPick(v)}
          >
            <DgIcon name={icon} size={16} />
          </button>
        )}
      </For>
    </div>
  );
}

function NumberField(props: { label: string; value: string; min: number; max: number; step: number; onChange: (v: string) => void }) {
  return (
    <label class="dg-num">
      <span>{props.label}</span>
      <input
        type="number"
        aria-label={props.label}
        data-tip={props.label}
        min={props.min}
        max={props.max}
        step={props.step}
        value={props.value}
        onChange={(e) => {
          const n = e.currentTarget.valueAsNumber;
          if (Number.isFinite(n)) props.onChange(String(Math.min(props.max, Math.max(props.min, n))));
        }}
      />
    </label>
  );
}

function ToggleChip(props: { icon: string; label: string; pressed: boolean; onClick: () => void }) {
  return (
    <button type="button" class="dg-chip" classList={{ 'is-on': props.pressed }} aria-label={props.label} data-tip={props.label} aria-pressed={props.pressed} onClick={() => props.onClick()}>
      <DgIcon name={props.icon} size={15} />
      {props.label}
    </button>
  );
}

function StyleSelect(props: { label: string; value: string | null; options: [string, string][]; onPick: (v: string) => void }) {
  return (
    <select class="dg-style-select" aria-label={props.label} data-tip={props.label} onChange={(e) => props.onPick(e.currentTarget.value)}>
      <Show when={props.value === null}>
        <option selected disabled>Mixed</option>
      </Show>
      <For each={props.options}>
        {([value, label]) => <option value={value} selected={props.value === value}>{label}</option>}
      </For>
    </select>
  );
}

function OpacitySlider(props: { label: string; value?: string; onChange: (v: string | null) => void }) {
  return (
    <label class="dg-slider">
      <span>{props.label}</span>
      <input
        type="range"
        aria-label={props.label}
        data-tip={props.label}
        min="0"
        max="100"
        step="1"
        value={props.value ?? '100'}
        onChange={(e) => props.onChange(e.currentTarget.value === '100' ? null : e.currentTarget.value)}
      />
    </label>
  );
}

function IconButton(props: { icon: string; label: string; onClick: () => void }) {
  return (
    <button type="button" class="dg-icon-btn" aria-label={props.label} data-tip={props.label} onClick={() => props.onClick()}>
      <DgIcon name={props.icon} size={17} />
    </button>
  );
}

function LinkField(props: { value: string; onCommit: (v: string) => void }) {
  const [draft, setDraft] = createSignal<string | null>(null);
  return (
    <div class="dg-link">
      <DgIcon name="link" size={15} />
      <input
        type="text"
        placeholder="[[Note]] or https://"
        aria-label="Link"
        value={draft() ?? props.value}
        onInput={(e) => setDraft(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
          e.stopPropagation();
        }}
        onBlur={() => {
          const v = draft();
          setDraft(null);
          if (v !== null && v !== props.value) props.onCommit(v.trim());
        }}
      />
    </div>
  );
}

const SIDES = ['top', 'right', 'bottom', 'left'];
const SPACING = [
  ['spacing', 'All sides', '2'],
  ['spacingTop', 'Top', '0'],
  ['spacingRight', 'Right', '0'],
  ['spacingBottom', 'Bottom', '0'],
  ['spacingLeft', 'Left', '0'],
];
const GRADIENT_DIRECTIONS: [string, string][] = [
  ['south', 'South'], ['east', 'East'], ['north', 'North'], ['west', 'West'], ['radial', 'Radial'],
];
const JUMP_STYLES: [string, string][] = [
  ['none', 'No jumps'], ['arc', 'Arc jump'], ['gap', 'Gap jump'], ['sharp', 'Sharp jump'], ['line', 'Line jump'],
];
const ELBOW_DIRECTIONS: [string, string][] = [['vertical', 'Horizontal elbow'], ['', 'Vertical elbow']];
const ROUTING_DEFAULTS: Patch = { noEdgeStyle: null, libavoidRouting: null };
const ROUTES: Record<string, Patch> = {
  straight: { ...ROUTING_DEFAULTS, edgeStyle: null, curved: null },
  orthogonal: { ...ROUTING_DEFAULTS, edgeStyle: 'orthogonalEdgeStyle', curved: null },
  elbow: { ...ROUTING_DEFAULTS, edgeStyle: 'elbowEdgeStyle', elbow: 'vertical', curved: null },
  curved: { ...ROUTING_DEFAULTS, edgeStyle: 'orthogonalEdgeStyle', curved: '1' },
};

function routeOf(st: Record<string, string>): string {
  if (st.noEdgeStyle === '1') return 'straight';
  if (st.edgeStyle === 'orthogonalEdgeStyle') return st.curved === '1' ? 'curved' : 'orthogonal';
  if (st.edgeStyle === 'elbowEdgeStyle') return 'elbow';
  return st.edgeStyle ? '' : 'straight';
}

function fontOptions(fonts: string[], current?: string): [string, string][] {
  const options: [string, string][] = [['', 'Default'], ...fonts.map((family): [string, string] => [family, family])];
  if (current && !fonts.includes(current)) options.push([current, current.split(',')[0]]);
  return options;
}

const ARROWHEADS = [
  ['none', '0', 'None', 'headNone'],
  ['classic', '1', 'Classic', 'headArrow'],
  ['classic', '0', 'Classic outline', 'headArrowOutline'],
  ['block', '1', 'Block', 'headBlock'],
  ['block', '0', 'Block outline', 'headBlockOutline'],
  ['open', '0', 'Open', 'headOpen'],
  ['oval', '1', 'Oval', 'headCircle'],
  ['oval', '0', 'Oval outline', 'headCircleOutline'],
  ['diamond', '1', 'Diamond', 'headDiamond'],
  ['diamond', '0', 'Diamond outline', 'headDiamondOutline'],
  ['diamondThin', '1', 'Thin diamond', 'headDiamondThin'],
  ['diamondThin', '0', 'Thin diamond outline', 'headDiamondThinOutline'],
  ['ERmandOne', '0', 'Exactly one', 'headMandatoryOne'],
  ['ERmany', '0', 'Many', 'headMany'],
  ['ERzeroToMany', '0', 'Zero or many', 'headZeroToMany'],
] as const;

function ArrowPicker(props: { end: 'start' | 'end'; arrow: string; fill?: string; mixed: boolean; onPick: (arrow: string, fill: string) => void }) {
  let disclosure!: HTMLDetailsElement;
  let trigger!: HTMLElement;
  const label = props.end === 'start' ? 'Start arrowhead' : 'End arrowhead';
  const previewStyle = props.end === 'start' ? { transform: 'scaleX(-1)' } : undefined;
  const selected = () => props.mixed ? undefined : ARROWHEADS.find(([arrow, fill]) =>
    arrow === props.arrow && (arrow === 'none' || arrow === 'open' || arrow.startsWith('ER') || fill === (props.fill ?? '1')),
  );
  const close = () => {
    disclosure.open = false;
    trigger.focus();
  };
  return (
    <details class="dg-arrow-picker" ref={disclosure} onKeyDown={(e) => {
      if (e.key === 'Escape' && disclosure.open) {
        e.stopPropagation();
        close();
      }
    }}>
      <summary ref={trigger} class="dg-chip" aria-label={`${label}: ${selected()?.[2] ?? (props.mixed ? 'Mixed' : props.arrow)}`} data-tip={label}>
        <DgIcon name={selected()?.[3] ?? 'connector'} size={18} style={previewStyle} />
        {props.end === 'start' ? 'Start' : 'End'}
        <DgIcon name="chevronDown" size={13} />
      </summary>
      <div class="dg-arrow-options" role="radiogroup" aria-label={label}>
        <For each={ARROWHEADS}>
          {(item) => (
            <button
              type="button"
              class="dg-seg-btn"
              role="radio"
              aria-checked={selected() === item}
              classList={{ 'is-on': selected() === item }}
              aria-label={item[2]}
              data-tip={item[2]}
              onClick={() => { props.onPick(item[0], item[1]); close(); }}
            >
              <DgIcon name={item[3]} size={23} style={previewStyle} />
            </button>
          )}
        </For>
      </div>
    </details>
  );
}

function fontFlags(fs: string | undefined): string[] {
  const n = Number(fs) || 0;
  return [n & 1 ? 'bold' : '', n & 2 ? 'italic' : '', n & 4 ? 'underline' : ''].filter(Boolean);
}
