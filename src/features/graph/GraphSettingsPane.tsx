import { createEffect, createSignal, onCleanup, For, Index, Show, type JSX } from 'solid-js';
import type { App } from '@/core/app';
import { linkTypeColor } from '@/core/metadata/linkTypes';
import { Button, IconButton, Slider, TextInput, Toggle } from '@/ui/primitives';
import { EmptyState, FilterBox, SectionHeader } from '../panes/shared/common';
import { GRAPH_SETTINGS_PANE, type GraphSettingsHub, type GraphSurfaceHandle } from './settingsHub';
import { GraphPresets } from './GraphPresets';
import { MAX_GRAPH_GROUPS } from './presets';
import './settingsPane.css';

export { GRAPH_SETTINGS_PANE };

const GROUP_PALETTE = ['#e5484d', '#e8833a', '#d9a514', '#2fa35f', '#12a5b8', '#2f80ed', '#8a63d2', '#d6499b'];

function Switch(props: { label: string; value: boolean; onChange: (v: boolean) => void; hint?: string }) {
  return (
    <div class="gs-row" title={props.hint}>
      <span class="gs-label">{props.label}</span>
      <Toggle value={props.value} onChange={props.onChange} label={props.label} />
    </div>
  );
}

function Range(props: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onInput: (v: number) => void;
  format?: (v: number) => string;
  children?: JSX.Element;
}) {
  return (
    <div class="gs-range">
      <span class="gs-label">{props.label}</span>
      <Slider value={props.value} min={props.min} max={props.max} step={props.step ?? 0.01} aria-label={props.label} format={props.format} onInput={props.onInput} onChange={props.onInput} />
      {props.children}
    </div>
  );
}

function Section(props: { hub: GraphSettingsHub; id: string; title: string; children: JSX.Element }) {
  return (
    <section class="gs-section" data-section={props.id}>
      <SectionHeader title={props.title} open={!props.hub.isCollapsed(props.id)} onToggle={() => props.hub.toggleSection(props.id)} />
      <Show when={!props.hub.isCollapsed(props.id)}>
        <div class="gs-body">{props.children}</div>
      </Show>
    </section>
  );
}

function Settings(props: { app: App; hub: GraphSettingsHub; s: GraphSurfaceHandle }) {
  const o = () => props.s.opts;
  const set = props.s.set;
  const local = () => props.s.mode === 'local';
  const [draft, setDraft] = createSignal<string | null>(null);
  let timer: ReturnType<typeof setTimeout> | undefined;

  onCleanup(() => clearTimeout(timer));
  createEffect(() => {
    void props.s.preset?.id();
    void o().search;
    clearTimeout(timer);
    setDraft(null);
  });

  const updateGroup = (i: number, patch: Partial<{ query: string; color: string }>) =>
    set('groups', o().groups.map((g, k) => (k === i ? { ...g, ...patch } : g)));
  const moveGroup = (i: number, by: -1 | 1) => {
    const next = [...o().groups];
    const j = i + by;
    if (j < 0 || j >= next.length) return;
    [next[i], next[j]] = [next[j], next[i]];
    set('groups', next);
  };

  return (
    <>
      <Show when={props.s.preset}>
        <Section hub={props.hub} id="presets" title="Presets">
          <GraphPresets app={props.app} hub={props.hub} surface={props.s} />
        </Section>
      </Show>
      <Section hub={props.hub} id="filters" title="Filters">
        <FilterBox
          value={draft() ?? o().search}
          placeholder="Search files"
          onInput={(v) => {
            setDraft(v);
            clearTimeout(timer);
            timer = setTimeout(() => {
              set('search', v);
              setDraft(null);
            }, 260);
          }}
        />
        <Show when={props.s.searchError()}>
          <div class="gs-error">{props.s.searchError()}</div>
        </Show>
        <Switch label="Tags" value={o().showTags} onChange={(v) => set('showTags', v)} />
        <Switch label="Attachments" value={o().showAttachments} onChange={(v) => set('showAttachments', v)} />
        <Switch label="Canvases" value={o().showCanvases !== false} onChange={(v) => set('showCanvases', v)} />
        <Switch label="Diagrams" value={o().showDiagrams !== false} onChange={(v) => set('showDiagrams', v)} />
        <Switch label="Existing files only" value={o().existingOnly} onChange={(v) => set('existingOnly', v)} />
        <Show when={!local()}>
          <Switch label="Orphans" value={o().showOrphans} onChange={(v) => set('showOrphans', v)} hint="Notes with no links" />
        </Show>
      </Section>

      <Show when={local()}>
        <Section hub={props.hub} id="local" title="Local graph">
          <Range label="Depth" value={o().depth} min={1} max={5} step={1} onInput={(v) => set('depth', v)} />
          <Switch label="Incoming links" value={o().incoming} onChange={(v) => set('incoming', v)} />
          <Switch label="Outgoing links" value={o().outgoing} onChange={(v) => set('outgoing', v)} />
          <Switch label="Neighbor links" value={o().neighborLinks} onChange={(v) => set('neighborLinks', v)} />
        </Section>
      </Show>

      <Section hub={props.hub} id="groups" title="Groups">
        <Index each={o().groups}>
          {(g, i) => (
            <div class="gs-group">
              <label class="gs-swatch" style={{ '--gs-swatch': g().color }} title="Group color">
                <input type="color" value={g().color} aria-label="Group color" onInput={(e) => updateGroup(i, { color: e.currentTarget.value })} />
              </label>
              <TextInput class="gs-group-query" value={g().query} placeholder="path:folder or tag:#x" aria-label="Group query" onChange={(v) => updateGroup(i, { query: v })} />
              <IconButton icon="chevron-up" label="Move group up" size={14} disabled={i === 0} onClick={() => moveGroup(i, -1)} />
              <IconButton icon="chevron-down" label="Move group down" size={14} disabled={i === o().groups.length - 1} onClick={() => moveGroup(i, 1)} />
              <IconButton icon="trash-2" label="Remove group" size={14} onClick={() => set('groups', o().groups.filter((_, k) => k !== i))} />
            </div>
          )}
        </Index>
        <Button class="gs-add" icon="plus" disabled={o().groups.length >= MAX_GRAPH_GROUPS} onClick={() => {
          if (o().groups.length < MAX_GRAPH_GROUPS) set('groups', [...o().groups, { query: '', color: GROUP_PALETTE[o().groups.length % GROUP_PALETTE.length] }]);
        }}>
          New group
        </Button>
        <Show when={o().groups.length >= MAX_GRAPH_GROUPS}><div class="gs-preset-status" role="status">Up to {MAX_GRAPH_GROUPS} groups per graph.</div></Show>
      </Section>

      <Show when={props.s.linkTypes?.().length}>
        <Section hub={props.hub} id="linktypes" title="Link types">
          <div class="gs-legend" data-testid="graph-link-types">
            <For each={props.s.linkTypes!()}>
              {(t) => {
                const shown = () => !o().hiddenLinkTypes.includes(t.name);
                const toggle = (v: boolean) => set('hiddenLinkTypes', v ? o().hiddenLinkTypes.filter((n) => n !== t.name) : [...o().hiddenLinkTypes, t.name]);
                return (
                  <div class="gs-row gs-legend-row" classList={{ 'is-hidden': !shown() }} data-type={t.name}>
                    <span class="gs-legend-swatch" style={{ '--gs-swatch': linkTypeColor(t.name) }} aria-hidden="true" />
                    <span class="gs-label gs-legend-name">{t.name}</span>
                    <span class="gs-legend-count">{t.count.toLocaleString()}</span>
                    <Toggle value={shown()} onChange={toggle} label={`Show ${t.name} links`} />
                  </div>
                );
              }}
            </For>
          </div>
        </Section>
      </Show>

      <Section hub={props.hub} id="display" title="Display">
        <Switch label="Arrows" value={o().showArrows} onChange={(v) => set('showArrows', v)} />
        <Range label="Text fade threshold" value={o().textFade} min={-3} max={3} step={0.1} onInput={(v) => set('textFade', v)} format={(v) => v.toFixed(1)}>
          <div class="gs-range-ends" aria-hidden="true">
            <span>More labels</span>
            <span>Fewer labels</span>
          </div>
        </Range>
        <Range label="Node size" value={o().nodeSize} min={0.3} max={4} step={0.05} onInput={(v) => set('nodeSize', v)} format={(v) => `${v.toFixed(2)}x`} />
        <Range label="Link thickness" value={o().linkThickness} min={0.2} max={5} step={0.05} onInput={(v) => set('linkThickness', v)} format={(v) => `${v.toFixed(2)}x`} />
        <Switch label="Pin dragged nodes" value={o().pinDragged} onChange={(v) => set('pinDragged', v)} hint="Dragged nodes stay where you drop them" />
      </Section>

      <Section hub={props.hub} id="forces" title="Forces">
        <Range label="Center force" value={o().centerForce} min={0} max={1} onInput={(v) => set('centerForce', v)} format={(v) => v.toFixed(2)} />
        <Range label="Repel force" value={o().repelForce} min={0} max={20} step={0.1} onInput={(v) => set('repelForce', v)} format={(v) => v.toFixed(1)} />
        <Range label="Link force" value={o().linkForce} min={0} max={1} onInput={(v) => set('linkForce', v)} format={(v) => v.toFixed(2)} />
        <Range label="Link distance" value={o().linkDistance} min={30} max={500} step={1} onInput={(v) => set('linkDistance', v)} format={(v) => String(Math.round(v))} />
      </Section>

      <Section hub={props.hub} id="actions" title="Actions">
        <div class="gs-actions">
          <Button icon="play" onClick={() => props.s.animate()}>Animate</Button>
          <Button icon="pin-off" onClick={() => props.s.unpinAll()}>Unpin all</Button>
          <Button icon="rotate-ccw" onClick={() => props.s.reset()}>Restore defaults</Button>
        </div>
      </Section>
    </>
  );
}

/** Sidebar pane that edits the settings of the active graph tab. */
export function GraphSettingsPane(props: { app: App; hub: GraphSettingsHub }) {
  return (
    <div class="gs-pane">
      <Show
        when={props.hub.current()}
        keyed
        fallback={
          <EmptyState icon="waypoints" title="No graph open">
            Open the graph view to adjust its filters, groups, display and forces.
            <div class="gs-empty-action">
              <Button variant="primary" icon="waypoints" onClick={() => void props.app.workspace.openView('graph')}>Open graph view</Button>
            </div>
          </EmptyState>
        }
      >
        {(s) => (
          <>
            <div class="gs-target" data-testid="graph-settings-target">{s.label()}</div>
            <div class="ps-scroll gs-scroll">
              <Settings app={props.app} hub={props.hub} s={s} />
            </div>
          </>
        )}
      </Show>
    </div>
  );
}

export default GraphSettingsPane;
