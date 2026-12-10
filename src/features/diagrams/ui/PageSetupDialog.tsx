import { createSignal, For, Show } from 'solid-js';
import { Button, Select, SettingRow, Toggle } from '@/ui/primitives';
import { ld, NEUTRALS, PALETTES, skinOf } from '../presets';
import type { PageSetup } from '../protocolAreas';
import type { DiagramSession } from '../session';
import { isDiagramColor, saveViewSettings } from '../viewSettings';
import { DgIcon } from './icons';
import './settings.css';

const paperFormats = [
  { value: 'a3', label: 'A3', width: 1169, height: 1654 },
  { value: 'a4', label: 'A4', width: 827, height: 1169 },
  { value: 'a5', label: 'A5', width: 583, height: 827 },
  { value: 'b4', label: 'B4', width: 980, height: 1390 },
  { value: 'b5', label: 'B5', width: 690, height: 980 },
  { value: 'letter', label: 'US Letter', width: 850, height: 1100 },
  { value: 'legal', label: 'US Legal', width: 850, height: 1400 },
  { value: 'tabloid', label: 'Tabloid', width: 1100, height: 1700 },
  { value: 'wide', label: '16:9 screen', width: 900, height: 1600, landscape: true },
  { value: 'screen', label: '4:3 screen', width: 1200, height: 1600, landscape: true },
];

const unitOptions = [
  { value: 'px', label: 'Pixels (px)' },
  { value: 'mm', label: 'Millimeters (mm)' },
  { value: 'in', label: 'Inches (in)' },
] as const;
type PaperUnit = typeof unitOptions[number]['value'];
const pixelsPerUnit: Record<PaperUnit, number> = { px: 1, mm: 96 / 25.4, in: 96 };

function matchedPreset(width: number, height: number): string {
  return paperFormats.find((format) => Math.abs(format.width - Math.min(width, height)) <= 1
    && Math.abs(format.height - Math.max(width, height)) <= 1)?.value ?? 'custom';
}

export function openPageSetup(session: DiagramSession): void {
  const { ui } = session.app;
  void session.engine.call('pageSetup').then((initial) => {
    ui.modal({
      title: 'Page setup',
      class: 'dg-settings-dialog',
      content: (close) => <PageSetupForm session={session} initial={initial} close={close} />,
    });
  }).catch((error: Error) => ui.notice(error.message, { kind: 'error' }));
}

function PageSetupForm(props: { session: DiagramSession; initial: PageSetup; close: () => void }) {
  const { session, initial } = props;
  const [draft, setDraft] = createSignal(initial);
  const [preset, setPreset] = createSignal(matchedPreset(initial.width, initial.height));
  const [landscape, setLandscape] = createSignal(initial.width > initial.height);
  const [unit, setUnit] = createSignal<PaperUnit>('px');
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal('');
  const setField = <K extends keyof PageSetup>(key: K, value: PageSetup[K]) => {
    setDraft((previous) => ({ ...previous, [key]: value }));
  };
  const setPaper = (width: number, height: number) => setDraft((previous) => ({ ...previous, width, height }));

  function choosePreset(value: string): void {
    setPreset(value);
    const format = paperFormats.find((entry) => entry.value === value);
    if (!format) return;
    const wide = format.landscape ?? landscape();
    setLandscape(wide);
    setPaper(wide ? format.height : format.width, wide ? format.width : format.height);
  }

  function orient(wide: boolean): void {
    if (landscape() === wide) return;
    setLandscape(wide);
    const { width, height } = draft();
    setPaper(height, width);
  }

  const numberField = (key: 'width' | 'height' | 'pageScale' | 'gridSize', label: string, min: number, max: number) => {
    const factor = () => key === 'pageScale' ? 0.01 : key === 'gridSize' ? 1 : pixelsPerUnit[unit()];
    return (
      <input
        class="text-input dg-settings-number"
        type="number"
        aria-label={label}
        min={min / factor()}
        max={max / factor()}
        step="any"
        required
        value={Number.isFinite(draft()[key]) ? draft()[key] / factor() : ''}
        onInput={(event) => {
          const value = event.currentTarget.valueAsNumber * factor();
          setField(key, value);
          const { width, height } = draft();
          if ((key === 'width' || key === 'height') && width !== height && Number.isFinite(width + height)) {
            setLandscape(width > height);
          }
        }}
      />
    );
  };

  const toggle = (key: 'pageView' | 'grid' | 'math' | 'shadow', label: string) => (
    <SettingRow name={label}>
      <Toggle label={label} value={draft()[key]} onChange={(value) => setField(key, value)} />
    </SettingRow>
  );

  async function apply(): Promise<void> {
    if (busy()) return;
    const patch = Object.fromEntries(Object.entries(draft()).filter(([key, value]) => (
      initial[key as keyof PageSetup] !== value
    ))) as Partial<PageSetup>;
    setBusy(true);
    setError('');
    try {
      if (Object.keys(patch).length) await session.engine.call('setPageSetup', patch);
      if (patch.gridColor !== undefined) saveViewSettings(session.app, { gridColor: patch.gridColor });
      props.close();
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const swatches = () => [
    ...PALETTES[skinOf(session.app.settings.store.appearance.themeName)].map((entry) => ({ name: entry.name, color: ld(entry.tint) })),
    ...NEUTRALS.map((entry) => ({ name: entry.name, color: ld(entry.pair) })),
  ];

  return (
    <form class="dialog-body dg-settings-body" onSubmit={(event) => { event.preventDefault(); void apply(); }}>
      <fieldset class="dg-settings-section" disabled={busy()}>
        <legend>Paper</legend>
        <SettingRow name="Size">
          <Select aria-label="Paper size" value={preset()} options={[...paperFormats, { value: 'custom', label: 'Custom' }]} onChange={choosePreset} />
        </SettingRow>
        <SettingRow name="Orientation">
          <div class="dg-seg dg-settings-orientation" role="group" aria-label="Orientation">
            <button type="button" class="dg-seg-btn" classList={{ 'is-on': !landscape() }} aria-pressed={!landscape()} onClick={() => orient(false)}>Portrait</button>
            <button type="button" class="dg-seg-btn" classList={{ 'is-on': landscape() }} aria-pressed={landscape()} onClick={() => orient(true)}>Landscape</button>
          </div>
        </SettingRow>
        <Show when={preset() === 'custom'}>
          <SettingRow name="Units">
            <Select<PaperUnit> aria-label="Paper units" value={unit()} options={[...unitOptions]} onChange={setUnit} />
          </SettingRow>
          <SettingRow name="Width">{numberField('width', 'Paper width', 10, 100000)}</SettingRow>
          <SettingRow name="Height">{numberField('height', 'Paper height', 10, 100000)}</SettingRow>
        </Show>
      </fieldset>
      <fieldset class="dg-settings-section" disabled={busy()}>
        <legend>Page</legend>
        {toggle('pageView', 'Show page boundaries')}
        <SettingRow name="Background" vertical>
          <div class="dg-settings-colors">
            <Button aria-pressed={draft().background === null} onClick={() => setField('background', null)}>None</Button>
            <For each={swatches()}>
              {(entry) => (
                <button
                  type="button"
                  class="dg-swatch"
                  aria-label={entry.name}
                  title={entry.name}
                  aria-pressed={draft().background === entry.color}
                  style={{ '--dg-swatch': entry.color }}
                  onClick={() => setField('background', entry.color)}
                />
              )}
            </For>
            <ColorInput label="Custom background color" value={draft().background} onChange={(value) => setField('background', value)} />
          </div>
        </SettingRow>
        <SettingRow name="Page scale (%)">{numberField('pageScale', 'Page scale percent', 0.05, 16)}</SettingRow>
      </fieldset>
      <fieldset class="dg-settings-section" disabled={busy()}>
        <legend>Grid</legend>
        {toggle('grid', 'Show grid')}
        <SettingRow name="Grid size">{numberField('gridSize', 'Grid size', 1, 1000)}</SettingRow>
        <SettingRow name="Grid color">
          <div class="dg-settings-colors">
            <Button aria-pressed={draft().gridColor === null} onClick={() => setField('gridColor', null)}>Theme</Button>
            <ColorInput label="Custom grid color" value={draft().gridColor} onChange={(value) => setField('gridColor', value)} />
          </div>
        </SettingRow>
      </fieldset>
      <fieldset class="dg-settings-section" disabled={busy()}>
        <legend>Options</legend>
        {toggle('math', 'Mathematical typesetting')}
        {toggle('shadow', 'Shadow')}
      </fieldset>
      <Show when={error()}><p class="dg-settings-error" role="alert">{error()}</p></Show>
      <div class="dialog-actions">
        <Button onClick={props.close} disabled={busy()}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={busy()}>Apply</Button>
      </div>
    </form>
  );
}

function ColorInput(props: { label: string; value: string | null; onChange: (value: string) => void }) {
  const sample = () => isDiagramColor(props.value) && props.value.toLowerCase() !== 'none' ? props.value : undefined;
  const color = () => {
    const values = sample()?.match(/#[\da-f]{6}|#[\da-f]{3}/gi) ?? NEUTRALS[0].pair;
    const dark = document.body.classList.contains('theme-dark') || document.documentElement.classList.contains('theme-dark');
    const value = (dark ? values[1] : undefined) ?? values[0];
    return value?.length === 4 ? value.replace(/[\da-f]/gi, (digit) => digit.repeat(2)) : value;
  };
  return (
    <label class="dg-swatch dg-settings-color-input" title={props.label} style={{ '--dg-swatch': sample() }}>
      <DgIcon name="dropper" size={14} />
      <input type="color" aria-label={props.label} value={color()} onInput={(event) => props.onChange(event.currentTarget.value)} />
    </label>
  );
}
