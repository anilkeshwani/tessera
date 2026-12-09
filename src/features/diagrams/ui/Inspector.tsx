import { createEffect, createMemo, createSignal, For, Show, type JSX } from 'solid-js';
import type { App } from '@/core/app';
import { ld, NEUTRALS, PALETTES, schemeColor, skinOf, type Skin } from '../presets';
import type { DiagramSession } from '../session';
import { DgIcon } from './icons';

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
          </Group>
        </Show>

        <Show when={hasVertices()}>
          <Group label="Fill">
            <Swatches skin={skin()} value={style().fillColor} tint onPick={(c) => apply({ fillColor: c })} />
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
          </Group>
          <Group label="Text">
            <Swatches skin={skin()} value={style().fontColor} onPick={(c) => apply({ fontColor: c })} compact />
            <div class="dg-row">
              <Segmented
                label="Text style"
                multi
                value={fontFlags(style().fontStyle)}
                options={[['bold', 'bold'], ['italic', 'italic'], ['underline', 'underline']]}
                onPick={(v) => apply({ fontStyle: String(toggleFlag(style().fontStyle, v)) })}
              />
              <NumberField label="Size" value={style().fontSize ?? '12'} min={4} max={200} step={1} onChange={(v) => apply({ fontSize: v })} />
            </div>
            <div class="dg-row">
              <Segmented
                label="Alignment"
                value={style().align ?? 'center'}
                options={[['left', 'textLeft'], ['center', 'textCenter'], ['right', 'textRight']]}
                onPick={(v) => apply({ align: v })}
              />
            </div>
          </Group>
          <Group label="Effects">
            <div class="dg-row">
              <ToggleChip icon="rounded" label="Rounded" pressed={style().rounded === '1'} onClick={() => apply({ rounded: style().rounded === '1' ? '0' : '1' })} />
              <ToggleChip icon="shadow" label="Shadow" pressed={style().shadow === '1'} onClick={() => apply({ shadow: style().shadow === '1' ? null : '1' })} />
              <ToggleChip icon="sketch" label="Sketch" pressed={style().sketch === '1'} onClick={() => apply(style().sketch === '1' ? { sketch: null, curveFitting: null, jiggle: null } : { sketch: '1', curveFitting: '1', jiggle: '2' })} />
            </div>
            <label class="dg-slider">
              <span>Opacity</span>
              <input
                type="range"
                min="10"
                max="100"
                step="5"
                value={style().opacity ?? '100'}
                onChange={(e) => apply({ opacity: e.currentTarget.value === '100' ? null : e.currentTarget.value })}
              />
            </label>
          </Group>
        </Show>

        <Show when={hasEdges()}>
          <Group label="Connector">
            <Segmented
              label="Route"
              value={routeOf(style())}
              options={[['straight', 'routeStraight'], ['orthogonal', 'routeOrthogonal'], ['elbow', 'routeElbow'], ['curved', 'routeCurved']]}
              onPick={(v) => apply(ROUTES[v])}
            />
            <Swatches skin={skin()} value={style().strokeColor} onPick={(c) => apply({ strokeColor: c })} />
            <div class="dg-row">
              <Segmented
                label="Start"
                value={headOf(style().startArrow, style().startFill)}
                options={HEADS}
                onPick={(v) => apply(headPatch('start', v))}
                flip
              />
              <Segmented label="End" value={headOf(style().endArrow, style().endFill)} options={HEADS} onPick={(v) => apply(headPatch('end', v))} />
            </div>
            <div class="dg-row">
              <Segmented
                label="Line pattern"
                value={style().dashed === '1' ? 'dashed' : 'solid'}
                options={[['solid', 'solid'], ['dashed', 'dashed']]}
                onPick={(v) => apply({ dashed: v === 'dashed' ? '1' : null })}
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

function Swatches(props: { skin: Skin; value: string | undefined; onPick: (c: string | null) => void; tint?: boolean; compact?: boolean }) {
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
    <div class="dg-swatches" role="radiogroup">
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

function Segmented(props: { label: string; value: string | string[]; options: [string, string][]; onPick: (v: string) => void; multi?: boolean; flip?: boolean }) {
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
            aria-pressed={props.multi ? on(v) : undefined}
            aria-checked={props.multi ? undefined : on(v)}
            aria-label={`${props.label}: ${v}`}
            data-tip={v[0].toUpperCase() + v.slice(1)}
            onClick={() => props.onPick(v)}
          >
            <DgIcon name={icon} size={16} style={props.flip ? { transform: 'scaleX(-1)' } : undefined} />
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
        min={props.min}
        max={props.max}
        step={props.step}
        value={props.value}
        onChange={(e) => {
          const n = Number(e.currentTarget.value);
          if (Number.isFinite(n)) props.onChange(String(Math.min(props.max, Math.max(props.min, n))));
        }}
      />
    </label>
  );
}

function ToggleChip(props: { icon: string; label: string; pressed: boolean; onClick: () => void }) {
  return (
    <button type="button" class="dg-chip" classList={{ 'is-on': props.pressed }} aria-pressed={props.pressed} onClick={() => props.onClick()}>
      <DgIcon name={props.icon} size={15} />
      {props.label}
    </button>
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

const ROUTES: Record<string, Patch> = {
  straight: { edgeStyle: null, curved: null, rounded: '0' },
  orthogonal: { edgeStyle: 'orthogonalEdgeStyle', curved: null, rounded: '1' },
  elbow: { edgeStyle: 'elbowEdgeStyle', curved: null, rounded: '0' },
  curved: { edgeStyle: 'orthogonalEdgeStyle', curved: '1', rounded: null },
};

function routeOf(st: Record<string, string>): string {
  if (st.curved === '1') return 'curved';
  if (st.edgeStyle === 'orthogonalEdgeStyle') return 'orthogonal';
  if (st.edgeStyle === 'elbowEdgeStyle') return 'elbow';
  return 'straight';
}

const HEADS: [string, string][] = [['none', 'headNone'], ['classic', 'headArrow'], ['block', 'headBlock'], ['open', 'headOpen'], ['diamond', 'headDiamond'], ['oval', 'headCircle'], ['many', 'headMany']];

function headOf(arrow: string | undefined, fill: string | undefined): string {
  if (!arrow || arrow === 'none') return 'none';
  if (arrow === 'block' && fill === '0') return 'open';
  if (arrow === 'ERmany') return 'many';
  if (arrow === 'diamondThin') return 'diamond';
  return arrow;
}

function headPatch(end: 'start' | 'end', v: string): Patch {
  const k = `${end}Arrow`;
  const f = `${end}Fill`;
  switch (v) {
    case 'none': return { [k]: 'none', [f]: null };
    case 'open': return { [k]: 'block', [f]: '0' };
    case 'many': return { [k]: 'ERmany', [f]: null };
    case 'diamond': return { [k]: 'diamondThin', [f]: '1' };
    default: return { [k]: v, [f]: '1' };
  }
}

function fontFlags(fs: string | undefined): string[] {
  const n = Number(fs) || 0;
  return [n & 1 ? 'bold' : '', n & 2 ? 'italic' : '', n & 4 ? 'underline' : ''].filter(Boolean);
}

function toggleFlag(fs: string | undefined, flag: string): number {
  const n = Number(fs) || 0;
  const bit = flag === 'bold' ? 1 : flag === 'italic' ? 2 : 4;
  return n ^ bit;
}
