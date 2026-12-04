import { Show } from 'solid-js';
import type { App } from '@/core/app';
import { Button, IconButton, Select } from '@/ui/primitives';
import { graphPresets, presetActions } from './presetActions';
import type { GraphSettingsHub, GraphSurfaceHandle } from './settingsHub';

export function GraphPresets(props: { app: App; hub: GraphSettingsHub; surface: GraphSurfaceHandle }) {
  const store = graphPresets(props.app, props.hub);
  const target = props.surface.preset!;
  const actions = presetActions(props.app, props.hub, props.surface);
  const current = () => store.find(target.id(), props.surface.mode);
  const modified = () => { const p = current(); return p && target.modified(p); };
  const label = () => `${current()?.name ?? 'Unsaved settings'}${modified() ? ' (modified)' : ''}`;
  return <Show when={store.ready()} fallback={
    <Show when={store.error()} fallback={<div role="status">Loading presets...</div>}>
      <div role="status">Could not load presets.</div>
      <Button onClick={() => void store.load().catch(() => {})}>Retry loading presets</Button>
    </Show>
  }>
    <div class="gs-preset-picker">
      <Select aria-label={`Graph preset: ${label()}`} value={current()?.id ?? ''} options={[
        ...(!current() ? [{ value: '', label: 'Unsaved settings' }] : []),
        ...store.list(props.surface.mode).map((p) => ({ value: p.id, label: `${p.name}${p.id === target.id() && modified() ? ' (modified)' : ''}` })),
      ]} onChange={(id) => { const p = store.find(id, props.surface.mode); if (p) target.apply(p); }} />
      <IconButton icon="ellipsis" label="Preset actions" onClick={(ev) => { const r = ev.currentTarget.getBoundingClientRect(); props.app.ui.menu(actions.menu(), { x: r.left, y: r.bottom }); }} />
    </div>
    <span class="gs-preset-status" role="status" aria-live="polite" aria-label={label()}>{modified() ? 'Unsaved changes' : current()?.readonly ? 'Built-in preset' : current() ? 'Saved preset' : 'Save these settings as a preset'}</span>
    <label class="gs-preset-layout" title="Save the camera and pinned node positions"><input class="db-check" type="checkbox" checked={target.includeLayout()} onChange={(e) => target.setIncludeLayout(e.currentTarget.checked)} />Include layout</label>
    <div class="gs-actions">
      <Button onClick={actions.save}>Save as new</Button>
      <Button disabled={!current() || current()?.readonly || !modified()} onClick={actions.update}>Update</Button>
    </div>
    <Show when={current() && store.defaultId(props.surface.mode) === current()?.id}>
      <span class="gs-preset-status">Default for new {props.surface.mode} graph tabs</span>
    </Show>
  </Show>;
}
