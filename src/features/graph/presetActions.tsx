import { createSignal } from 'solid-js';
import type { App } from '@/core/app';
import type { MenuItem } from '@/ui/api';
import { Button } from '@/ui/primitives';
import type { GraphSettingsHub, GraphSurfaceHandle } from './settingsHub';
import { exportGraphPreset, GraphPresetStore, importGraphPreset, PRESET_JSON_LIMIT, type GraphPreset } from './presets';

export function graphPresets(app: App, hub: GraphSettingsHub): GraphPresetStore {
  return hub.presets ??= new GraphPresetStore(app);
}

export function presetActions(app: App, hub: GraphSettingsHub, surface: GraphSurfaceHandle) {
  const store = graphPresets(app, hub);
  const target = surface.preset!;
  const current = () => store.find(target.id(), surface.mode);
  const run = (fn: () => Promise<void>) => void fn().catch((error) => app.ui.notice(String(error instanceof Error ? error.message : error), { kind: 'error' }));

  const save = () => run(async () => {
    const snapshot = target.snapshot();
    const name = await app.ui.prompt({ title: 'Save graph preset', placeholder: 'Preset name', confirmLabel: 'Save' });
    if (name === null) return;
    const preset = await store.save({ name, scope: surface.mode, ...snapshot });
    target.select(preset.id);
  });
  const update = () => run(async () => {
    const p = current();
    if (!p || p.readonly) return;
    await store.save({ ...p, ...target.snapshot() }, p.id);
  });
  const picker = () => app.ui.suggest({
    placeholder: 'Apply graph preset',
    items: (query: string) => store.list(surface.mode).filter((p) => p.name.toLowerCase().includes(query.toLowerCase())),
    render: (p: GraphPreset) => <span>{p.name}{p.id === target.id() ? ' (active)' : ''}</span>,
    onChoose: (p: GraphPreset) => target.apply(p),
    instructions: [{ key: '↵', label: 'Apply preset' }],
  });
  const exportPreset = () => {
    const p = current();
    if (!p) return;
    const json = exportGraphPreset(p);
    app.ui.modal({ title: 'Export graph preset', content: (close) => {
      const [error, setError] = createSignal('');
      return <div class="dialog-body gs-preset-dialog">
        <p class="dialog-message">Copy this saved preset as JSON.</p>
        <textarea class="text-input gs-preset-json" aria-label="Preset JSON" readonly value={json} onFocus={(e) => e.currentTarget.select()} />
        <div role="alert">{error()}</div>
        <div class="dialog-actions">
          <Button onClick={close}>Close</Button>
          <Button variant="primary" onClick={() => void navigator.clipboard.writeText(json).then(() => { app.ui.notice('Preset copied'); close(); }).catch(() => setError('Select the JSON and copy it with your keyboard.'))}>Copy to clipboard</Button>
        </div>
      </div>;
    } });
  };
  const importPreset = () => app.ui.modal({ title: 'Import graph preset', content: (close) => {
    const [json, setJson] = createSignal('');
    const [error, setError] = createSignal('');
    const [busy, setBusy] = createSignal(false);
    return <div class="dialog-body gs-preset-dialog">
      <p class="dialog-message">Paste a graph preset in JSON format. Import adds a copy to this vault.</p>
      <textarea class="text-input gs-preset-json" aria-label="Preset JSON" maxLength={PRESET_JSON_LIMIT + 1} value={json()} onInput={(e) => setJson(e.currentTarget.value)} />
      <div role="alert">{error()}</div>
      <div class="dialog-actions">
        <Button onClick={close}>Cancel</Button>
        <Button variant="primary" disabled={busy() || !json().trim()} onClick={async () => {
          setBusy(true);
          try {
            const p = await store.save(importGraphPreset(json()));
            if (p.scope === surface.mode) target.apply(p);
            else app.ui.notice(`Imported preset for ${p.scope} graphs`);
            close();
          } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
          finally { setBusy(false); }
        }}>Import</Button>
      </div>
    </div>;
  } });

  const menu = (): MenuItem[] => {
    const p = current();
    return [
      { label: 'Apply preset...', onClick: picker },
      { label: 'Save as new', onClick: save },
      { label: 'Update', disabled: !p || p.readonly, onClick: update },
      { label: 'Rename', disabled: !p || p.readonly, onClick: () => run(async () => {
        if (!p || p.readonly) return;
        const name = await app.ui.prompt({ title: 'Rename graph preset', value: p.name, confirmLabel: 'Rename' });
        if (name !== null) await store.save({ ...p, name }, p.id);
      }) },
      { label: 'Duplicate', disabled: !p, onClick: () => run(async () => {
        if (!p) return;
        const name = await app.ui.prompt({ title: 'Duplicate graph preset', value: `${p.name} copy`, confirmLabel: 'Duplicate' });
        if (name !== null) target.apply(await store.save({ ...p, name }));
      }) },
      { label: 'Delete', danger: true, disabled: !p || p.readonly, onClick: () => run(async () => {
        if (!p || p.readonly || !await app.ui.confirm({ title: 'Delete graph preset', message: `Delete “${p.name}”? Open graph tabs keep their settings.`, confirmLabel: 'Delete', danger: true })) return;
        await store.delete(p.id);
      }) },
      { type: 'separator' },
      { label: `Set as default for new ${surface.mode} graph tabs`, checked: !!p && store.defaultId(surface.mode) === p.id, disabled: !p, onClick: () => run(async () => { if (p) await store.setDefault(surface.mode, p.id); }) },
      { label: 'Reset to defaults', onClick: surface.reset },
      { type: 'separator' },
      { label: 'Export preset...', disabled: !p, onClick: exportPreset },
      { label: 'Import preset...', onClick: importPreset },
    ];
  };
  return { save, update, picker, menu };
}

export async function runGraphPresetCommand(app: App, hub: GraphSettingsHub, command: string): Promise<void> {
  const store = graphPresets(app, hub);
  await store.load();
  const surface = hub.current();
  if (!surface?.preset) { hub.openSettings(); return; }
  const actions = presetActions(app, hub, surface);
  if (command === 'apply') actions.picker();
  else if (command === 'save') actions.save();
  else {
    const list = store.list(surface.mode);
    const i = list.findIndex((p) => p.id === surface.preset!.id());
    const next = i < 0 ? (command === 'next' ? 0 : list.length - 1) : (i + (command === 'next' ? 1 : -1) + list.length) % list.length;
    surface.preset.apply(list[next]);
  }
}
