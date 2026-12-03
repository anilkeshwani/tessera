import { createSignal, For, Show, type JSX } from 'solid-js';
import { Icon } from '@/ui/Icon';
import type { GraphOptions, LocalGraphOptions } from './settings';

type AnyOptions = GraphOptions & Partial<LocalGraphOptions>;
type Setter = <K extends keyof LocalGraphOptions>(key: K, value: LocalGraphOptions[K]) => void;

const GROUP_PALETTE = ['#e5484d', '#e8833a', '#d9a514', '#2fa35f', '#12a5b8', '#2f80ed', '#8a63d2', '#d6499b'];

export function Switch(props: { label: string; value: boolean; onChange: (v: boolean) => void; hint?: string }) {
  return (
    <label class="gr-row gr-switch-row" title={props.hint}>
      <span class="gr-row-label">{props.label}</span>
      <button
        type="button"
        role="switch"
        aria-checked={props.value}
        aria-label={props.label}
        class="gr-switch"
        classList={{ 'is-on': props.value }}
        onClick={() => props.onChange(!props.value)}
      >
        <span class="gr-switch-knob" />
      </button>
    </label>
  );
}

export function Range(props: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  /** Fires on every input event, so forces and sizes update while dragging. */
  onInput: (v: number) => void;
  format?: (v: number) => string;
}) {
  const pct = () => ((props.value - props.min) / (props.max - props.min)) * 100;
  return (
    <label class="gr-row gr-range-row">
      <span class="gr-row-label">{props.label}</span>
      <span class="gr-range-value">{props.format ? props.format(props.value) : props.value}</span>
      <input
        type="range"
        class="gr-range"
        min={props.min}
        max={props.max}
        step={props.step ?? 0.01}
        value={props.value}
        aria-label={props.label}
        style={{ '--gr-fill': `${pct()}%` }}
        onInput={(e) => props.onInput(Number(e.currentTarget.value))}
      />
    </label>
  );
}

function Section(props: { id: string; title: string; collapsed: boolean; onToggle: (id: string) => void; children: JSX.Element; extra?: JSX.Element }) {
  return (
    <section class="gr-section" classList={{ 'is-collapsed': props.collapsed }}>
      <button type="button" class="gr-section-head" aria-expanded={!props.collapsed} onClick={() => props.onToggle(props.id)}>
        <Icon name="chevron-right" size={14} class="gr-section-chevron" />
        <span>{props.title}</span>
        {props.extra}
      </button>
      <Show when={!props.collapsed}>
        <div class="gr-section-body">{props.children}</div>
      </Show>
    </section>
  );
}

export interface PanelProps {
  opts: AnyOptions;
  set: Setter;
  local?: boolean;
  onReset: () => void;
  onAnimate: () => void;
  /** Search syntax error, shown under the filter box. */
  searchError?: string | null;
}

/** The collapsible settings card floating over a graph. */
export function GraphPanel(props: PanelProps) {
  const toggle = (id: string) => props.set('collapsed', { ...props.opts.collapsed, [id]: !props.opts.collapsed[id] });
  const isCollapsed = (id: string) => !!props.opts.collapsed[id];
  const [searchDraft, setSearchDraft] = createSignal<string | null>(null);
  let searchTimer: ReturnType<typeof setTimeout> | undefined;

  const updateGroup = (i: number, patch: Partial<{ query: string; color: string }>) => {
    const groups = props.opts.groups.map((g, k) => (k === i ? { ...g, ...patch } : g));
    props.set('groups', groups);
  };

  return (
    <Show
      when={props.opts.panelOpen}
      fallback={
        <button type="button" class="gr-panel-fab" aria-label="Graph settings" title="Graph settings" onClick={() => props.set('panelOpen', true)}>
          <Icon name="sliders-horizontal" size={16} />
        </button>
      }
    >
      <div class="gr-panel" role="region" aria-label="Graph settings" onPointerDown={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()}>
        <div class="gr-panel-head">
          <span class="gr-panel-title">{props.local ? 'Local graph' : 'Graph settings'}</span>
          <button type="button" class="gr-icon-btn" aria-label="Restore defaults" title="Restore defaults" onClick={() => props.onReset()}>
            <Icon name="rotate-ccw" size={14} />
          </button>
          <button type="button" class="gr-icon-btn" aria-label="Close settings" title="Close" onClick={() => props.set('panelOpen', false)}>
            <Icon name="x" size={15} />
          </button>
        </div>
        <div class="gr-panel-scroll">
          <Section id="filters" title="Filters" collapsed={isCollapsed('filters')} onToggle={toggle}>
            <div class="gr-search">
              <Icon name="search" size={14} class="gr-search-icon" />
              <input
                class="gr-search-input"
                type="search"
                placeholder="Search files…"
                spellcheck={false}
                value={searchDraft() ?? props.opts.search}
                aria-label="Filter graph"
                onInput={(e) => {
                  const v = e.currentTarget.value;
                  setSearchDraft(v);
                  clearTimeout(searchTimer);
                  searchTimer = setTimeout(() => {
                    props.set('search', v);
                    setSearchDraft(null);
                  }, 260);
                }}
              />
            </div>
            <Show when={props.searchError}>
              <div class="gr-search-error">{props.searchError}</div>
            </Show>
            <Show when={props.local}>
              <Range label="Depth" value={props.opts.depth ?? 1} min={1} max={5} step={1} onInput={(v) => props.set('depth', v)} />
              <Switch label="Incoming links" value={props.opts.incoming ?? true} onChange={(v) => props.set('incoming', v)} />
              <Switch label="Outgoing links" value={props.opts.outgoing ?? true} onChange={(v) => props.set('outgoing', v)} />
              <Switch label="Neighbor links" value={props.opts.neighborLinks ?? true} onChange={(v) => props.set('neighborLinks', v)} />
            </Show>
            <Switch label="Tags" value={props.opts.showTags} onChange={(v) => props.set('showTags', v)} />
            <Switch label="Attachments" value={props.opts.showAttachments} onChange={(v) => props.set('showAttachments', v)} />
            <Switch label="Existing files only" value={props.opts.existingOnly} onChange={(v) => props.set('existingOnly', v)} />
            <Show when={!props.local}>
              <Switch label="Orphans" value={props.opts.showOrphans} onChange={(v) => props.set('showOrphans', v)} hint="Notes with no links" />
            </Show>
          </Section>

          <Section id="groups" title="Groups" collapsed={isCollapsed('groups')} onToggle={toggle}>
            <For each={props.opts.groups}>
              {(g, i) => (
                <div class="gr-group">
                  <label class="gr-swatch" style={{ '--gr-swatch': g.color }} title="Group color">
                    <input type="color" value={g.color} aria-label="Group color" onInput={(e) => updateGroup(i(), { color: e.currentTarget.value })} />
                  </label>
                  <input
                    class="gr-group-query"
                    value={g.query}
                    placeholder="path:folder or tag:#x"
                    spellcheck={false}
                    aria-label="Group query"
                    onChange={(e) => updateGroup(i(), { query: e.currentTarget.value })}
                    onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
                  />
                  <button type="button" class="gr-icon-btn" aria-label="Remove group" title="Remove group" onClick={() => props.set('groups', props.opts.groups.filter((_, k) => k !== i()))}>
                    <Icon name="trash-2" size={14} />
                  </button>
                </div>
              )}
            </For>
            <button
              type="button"
              class="gr-add-group"
              onClick={() => props.set('groups', [...props.opts.groups, { query: '', color: GROUP_PALETTE[props.opts.groups.length % GROUP_PALETTE.length] }])}
            >
              <Icon name="plus" size={14} /> New group
            </button>
          </Section>

          <Section id="display" title="Display" collapsed={isCollapsed('display')} onToggle={toggle}>
            <Switch label="Arrows" value={props.opts.showArrows} onChange={(v) => props.set('showArrows', v)} />
            <Range label="Text fade threshold" value={props.opts.textFade} min={-3} max={3} step={0.1} onInput={(v) => props.set('textFade', v)} format={(v) => v.toFixed(1)} />
            <Range label="Node size" value={props.opts.nodeSize} min={0.3} max={4} step={0.05} onInput={(v) => props.set('nodeSize', v)} format={(v) => `${v.toFixed(2)}×`} />
            <Range label="Link thickness" value={props.opts.linkThickness} min={0.2} max={5} step={0.05} onInput={(v) => props.set('linkThickness', v)} format={(v) => `${v.toFixed(2)}×`} />
            <button type="button" class="gr-animate" onClick={() => props.onAnimate()}>
              <Icon name="play" size={14} /> Animate
            </button>
          </Section>

          <Section id="forces" title="Forces" collapsed={isCollapsed('forces')} onToggle={toggle}>
            <Range label="Center force" value={props.opts.centerForce} min={0} max={1} onInput={(v) => props.set('centerForce', v)} format={(v) => v.toFixed(2)} />
            <Range label="Repel force" value={props.opts.repelForce} min={0} max={20} step={0.1} onInput={(v) => props.set('repelForce', v)} format={(v) => v.toFixed(1)} />
            <Range label="Link force" value={props.opts.linkForce} min={0} max={1} onInput={(v) => props.set('linkForce', v)} format={(v) => v.toFixed(2)} />
            <Range label="Link distance" value={props.opts.linkDistance} min={30} max={500} step={1} onInput={(v) => props.set('linkDistance', v)} format={(v) => String(Math.round(v))} />
          </Section>
        </div>
      </div>
    </Show>
  );
}
