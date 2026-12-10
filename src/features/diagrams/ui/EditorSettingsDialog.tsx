import { createSignal, For } from 'solid-js';
import { Button, Select, SettingRow, Toggle } from '@/ui/primitives';
import type { DiagramUnit, ViewSettings } from '../protocolAreas';
import type { DiagramSession } from '../session';
import { loadViewSettings, saveViewSettings, type viewToggles } from '../viewSettings';
import './settings.css';

const units: { value: DiagramUnit; label: string }[] = [
  { value: 'px', label: 'Pixels (px)' },
  { value: 'pt', label: 'Points (pt)' },
  { value: 'in', label: 'Inches (in)' },
  { value: 'mm', label: 'Millimeters (mm)' },
  { value: 'cm', label: 'Centimeters (cm)' },
  { value: 'm', label: 'Meters (m)' },
];

type ToggleKey = typeof viewToggles[number];
const toggles: { key: ToggleKey; label: string; description: string }[] = [
  { key: 'zoomWheel', label: 'Zoom with mouse wheel', description: 'Zoom when you turn the wheel without a modifier key.' },
  { key: 'animations', label: 'Animations', description: 'Animate editor transitions.' },
  { key: 'guides', label: 'Guides', description: 'Show alignment guides while moving shapes.' },
  { key: 'connectionArrows', label: 'Connection arrows', description: 'Show arrows for adding a connector to a shape.' },
  { key: 'connectionPoints', label: 'Connection points', description: 'Show anchors where connectors can attach.' },
  { key: 'tooltips', label: 'Tooltips', description: 'Show notes when you hover over a shape or connector.' },
  { key: 'ruler', label: 'Ruler', description: 'Show rulers along the edges of the canvas.' },
];

export function openEditorSettings(session: DiagramSession, onChange: (settings: ViewSettings) => void): void {
  const { app } = session;
  app.ui.modal({
    title: 'Editor settings',
    class: 'dg-settings-dialog',
    content: (close) => {
      const [settings, setSettings] = createSignal(loadViewSettings(app));
      let pending = Promise.resolve();

      function change<K extends keyof ViewSettings>(field: K, value: ViewSettings[K]): void {
        setSettings((previous) => ({ ...previous, [field]: value }));
        const patch = { [field]: value };
        pending = pending.then(async () => {
          await session.engine.call('setViewSettings', patch);
          onChange(saveViewSettings(app, patch));
        }).catch((error: Error) => {
          if (settings()[field] === value) {
            setSettings((previous) => ({ ...previous, [field]: loadViewSettings(app)[field] }));
          }
          app.ui.notice(error.message, { kind: 'error' });
        });
      }

      return (
        <div class="dialog-body dg-settings-body">
          <SettingRow name="Units" description="Choose the units for rulers and measurements.">
            <Select<DiagramUnit> aria-label="Units" value={settings().units} options={units} onChange={(value) => change('units', value)} />
          </SettingRow>
          <For each={toggles}>
            {(entry) => (
              <SettingRow name={entry.label} description={entry.description}>
                <Toggle label={entry.label} value={settings()[entry.key]} onChange={(value) => change(entry.key, value)} />
              </SettingRow>
            )}
          </For>
          <div class="dialog-actions"><Button onClick={close}>Done</Button></div>
        </div>
      );
    },
  });
}
