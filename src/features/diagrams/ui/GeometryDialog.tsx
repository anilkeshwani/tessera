import { createSignal, For, Index, Show } from 'solid-js';
import { Button, IconButton, Select, SettingRow, Toggle } from '@/ui/primitives';
import type { DiagramUnit, GeometryApi, GeometryInfo, LoopSide } from '../protocolAreas';
import type { DiagramSession } from '../session';
import './data.css';

type Point = { x: number; y: number };
type DraftPoint = { x: string; y: string };
type GeometryPatch = Parameters<GeometryApi['setGeometry']>[0];

const PIXELS_PER_UNIT: Record<DiagramUnit, number> = {
  px: 1, pt: 96 / 72, in: 96, mm: 96 / 25.4, cm: 96 / 2.54, m: 96 / 0.0254,
};
const LOOP_LABELS: Record<LoopSide, string> = { north: 'Top', south: 'Bottom', east: 'Right', west: 'Left' };
const PRESETS = [
  { label: 'Start', position: -1 },
  { label: 'Middle', position: 0 },
  { label: 'End', position: 1 },
];

function numberValue(text: string, label: string, min = -1e6, max = 1e6): number {
  const value = text.trim() ? Number(text) : NaN;
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${label} must be between ${min} and ${max}.`);
  }
  return value;
}

function NumberField(props: { label: string; value: string; onInput: (v: string) => void; unit?: string }) {
  return (
    <label class="dg-data-field">
      <span>{props.label} <Show when={props.unit}><small>({props.unit})</small></Show></span>
      <input class="text-input" type="number" step="any" value={props.value}
        onInput={(event) => props.onInput(event.currentTarget.value)} />
    </label>
  );
}

function PointFields(props: { value: DraftPoint; onInput: (point: DraftPoint) => void; units: DiagramUnit }) {
  return (
    <div class="dg-data-pair">
      <NumberField label="X" unit={props.units} value={props.value.x} onInput={(x) => props.onInput({ ...props.value, x })} />
      <NumberField label="Y" unit={props.units} value={props.value.y} onInput={(y) => props.onInput({ ...props.value, y })} />
    </div>
  );
}

function Endpoint(props: {
  label: string;
  attached: string | null | undefined;
  value: DraftPoint | null;
  onInput: (point: DraftPoint) => void;
  units: DiagramUnit;
}) {
  return (
    <fieldset class="dg-data-fieldset">
      <legend>{props.label}</legend>
      <Show when={props.attached == null} fallback={<span>Attached to {props.attached || 'an unlabeled shape'}</span>}>
        <Show when={props.value} fallback={<Button onClick={() => props.onInput({ x: '0', y: '0' })}>Set point</Button>}>
          {(point) => <PointFields value={point()} onInput={props.onInput} units={props.units} />}
        </Show>
      </Show>
    </fieldset>
  );
}

function GeometryForm(props: { session: DiagramSession; info: GeometryInfo; units: DiagramUnit; close: () => void }) {
  const { info, units } = props;
  const factor = PIXELS_PER_UNIT[units];
  const posFactor = info.relative ? 1 : factor;
  const display = (value: number, scale = factor) => String(value / scale);
  const draft = (point: Point): DraftPoint => ({ x: display(point.x), y: display(point.y) });
  const px = (text: string, label: string, scale = factor, min = -1e6) => {
    const value = text.trim() ? Number(text) * scale : NaN;
    return numberValue(String(value), label, min);
  };
  const readPoint = (point: DraftPoint): Point => ({ x: px(point.x, 'X'), y: px(point.y, 'Y') });

  const [x, setX] = createSignal(display(info.x, posFactor));
  const [y, setY] = createSignal(display(info.y, posFactor));
  const [width, setWidth] = createSignal(display(info.width));
  const [height, setHeight] = createSignal(display(info.height));
  const [rotation, setRotation] = createSignal(String(info.rotation));
  const [fixed, setFixed] = createSignal(info.aspectFixed);
  const [offset, setOffset] = createSignal(draft(info.offset ?? { x: 0, y: 0 }));
  const [start, setStart] = createSignal(info.source ? draft(info.source) : null);
  const [end, setEnd] = createSignal(info.target ? draft(info.target) : null);
  const [points, setPoints] = createSignal(info.points.map(draft));
  const [side, setSide] = createSignal<LoopSide | ''>(info.loopSide ?? '');
  const [position, setPosition] = createSignal(String(info.edgeLabel?.position ?? 0));
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal('');

  const resize = (axis: 'width' | 'height', value: string) => {
    const set = axis === 'width' ? setWidth : setHeight;
    set(value);
    const amount = Number(value);
    if (!fixed() || !Number.isFinite(amount) || amount <= 0 || info.width <= 0 || info.height <= 0) return;
    if (axis === 'width') setHeight(String(amount * info.height / info.width));
    else setWidth(String(amount * info.width / info.height));
  };

  const updatePoint = (index: number, value: DraftPoint) =>
    setPoints((current) => current.map((point, i) => i === index ? value : point));
  const movePoint = (from: number, to: number) => {
    const next = points().slice();
    if (to < 0 || to >= next.length) return;
    [next[from], next[to]] = [next[to], next[from]];
    setPoints(next);
  };
  const sameDraft = (a: DraftPoint, b: DraftPoint) => a.x === b.x && a.y === b.y;

  const patch = (): GeometryPatch => {
    const changes: GeometryPatch = {};
    if (info.edgeLabel) {
      if (position() !== String(info.edgeLabel.position)) {
        changes.edgeLabelPosition = numberValue(position(), 'Position along the line', -1, 1);
      }
    } else if (info.kind === 'vertex') {
      if (x() !== display(info.x, posFactor)) changes.x = px(x(), 'X', posFactor);
      if (y() !== display(info.y, posFactor)) changes.y = px(y(), 'Y', posFactor);
      if (width() !== display(info.width)) changes.width = px(width(), 'Width', factor, 1);
      if (height() !== display(info.height)) changes.height = px(height(), 'Height', factor, 1);
      if (rotation() !== String(info.rotation)) changes.rotation = numberValue(rotation(), 'Rotation');
      if (fixed() !== info.aspectFixed) changes.aspectFixed = fixed();
      if (info.relative && !sameDraft(offset(), draft(info.offset ?? { x: 0, y: 0 }))) changes.offset = readPoint(offset());
    } else {
      for (const [key, value] of [['source', start()], ['target', end()]] as const) {
        const original = info[key];
        if (value && (!original || !sameDraft(value, draft(original)))) changes[key] = readPoint(value);
      }
      const waypoints = points();
      if (waypoints.length !== info.points.length || waypoints.some((point, i) => !sameDraft(point, draft(info.points[i])))) {
        changes.points = waypoints.map(readPoint);
      }
      const loopSide = side();
      if (loopSide && loopSide !== info.loopSide) changes.loopSide = loopSide;
      if (changes.points !== undefined && changes.loopSide) throw new Error('Apply the loop side and waypoint changes separately.');
    }
    return changes;
  };

  const apply = async () => {
    if (busy()) return;
    setBusy(true);
    setError('');
    try {
      const changes = patch();
      if (Object.keys(changes).length) await props.session.engine.call('setGeometry', changes);
      props.close();
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form class="dialog-body dg-data-body" onSubmit={(event) => { event.preventDefault(); void apply(); }}>
      <Show when={info.edgeLabel} fallback={
        <Show when={info.kind === 'vertex'} fallback={
          <>
            <div class="dg-data-pair">
              <Endpoint label="Start point" attached={info.sourceLabel} value={start()} onInput={setStart} units={units} />
              <Endpoint label="End point" attached={info.targetLabel} value={end()} onInput={setEnd} units={units} />
            </div>
            <fieldset class="dg-data-fieldset">
              <legend>Waypoints</legend>
              <table class="dg-data-table dg-data-waypoints">
                <tbody>
                  <Index each={points()}>
                    {(point, index) => (
                      <tr>
                        <th scope="row">{index + 1}</th>
                        <td><PointFields value={point()} onInput={(value) => updatePoint(index, value)} units={units} /></td>
                        <td>
                          <div class="dg-data-point-actions">
                            <IconButton icon="arrow-up" label={`Move waypoint ${index + 1} up`}
                              disabled={index === 0} onClick={() => movePoint(index, index - 1)} />
                            <IconButton icon="arrow-down" label={`Move waypoint ${index + 1} down`}
                              disabled={index === points().length - 1} onClick={() => movePoint(index, index + 1)} />
                            <IconButton icon="trash-2" label={`Remove waypoint ${index + 1}`}
                              onClick={() => setPoints((current) => current.filter((_, i) => i !== index))} />
                          </div>
                        </td>
                      </tr>
                    )}
                  </Index>
                </tbody>
              </table>
              <Button onClick={() => setPoints([...points(), { ...(points().at(-1) ?? start() ?? { x: '0', y: '0' }) }])}>Add waypoint</Button>
            </fieldset>
            <Show when={info.loop}>
              <div class="dg-data-field">Loop side
                <Select aria-label="Loop side" value={side()} onChange={setSide}
                  options={[
                    ...(!info.loopSide ? [{ value: '' as const, label: 'Choose a side' }] : []),
                    ...(info.loopSides ?? []).map((value) => ({ value, label: LOOP_LABELS[value] })),
                  ]} />
              </div>
            </Show>
          </>
        }>
          <Show when={info.relative} fallback={
            <div class="dg-data-pair">
              <NumberField label="X" unit={units} value={x()} onInput={setX} />
              <NumberField label="Y" unit={units} value={y()} onInput={setY} />
            </div>
          }>
            <fieldset class="dg-data-fieldset">
              <legend>Relative position</legend>
              <div class="dg-data-pair">
                <NumberField label="X" value={x()} onInput={setX} />
                <NumberField label="Y" value={y()} onInput={setY} />
              </div>
            </fieldset>
            <fieldset class="dg-data-fieldset">
              <legend>Offset</legend>
              <PointFields value={offset()} onInput={setOffset} units={units} />
            </fieldset>
          </Show>
          <div class="dg-data-pair">
            <NumberField label="Width" unit={units} value={width()} onInput={(value) => resize('width', value)} />
            <NumberField label="Height" unit={units} value={height()} onInput={(value) => resize('height', value)} />
          </div>
          <NumberField label="Rotation" unit="degrees" value={rotation()} onInput={setRotation} />
          <SettingRow class="dg-data-setting" name="Keep proportions">
            <Toggle value={fixed()} onChange={setFixed} label="Keep proportions" />
          </SettingRow>
        </Show>
      }>
        <div class="dg-seg dg-data-segments" role="group" aria-label="Label position presets">
          <For each={PRESETS}>
            {(preset) => <button type="button" class="dg-seg-btn" classList={{ 'is-on': position() === String(preset.position) }}
              aria-pressed={position() === String(preset.position)} onClick={() => setPosition(String(preset.position))}>{preset.label}</button>}
          </For>
        </div>
        <NumberField label="Position along the line" value={position()} onInput={setPosition} />
      </Show>
      <Show when={error()}><div class="dg-data-error" role="alert">{error()}</div></Show>
      <div class="dialog-actions">
        <Button onClick={props.close} disabled={busy()}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={busy()}>Apply</Button>
      </div>
    </form>
  );
}

export async function openGeometry(session: DiagramSession, units: DiagramUnit = 'px'): Promise<void> {
  const ui = session.app.ui;
  const info = await session.engine.call('geometry');
  if (!info) {
    ui.notice('Select one shape or connector to edit its geometry.');
    return;
  }
  ui.modal({
    title: 'Edit geometry',
    class: 'dg-data-dialog',
    content: (close) => <GeometryForm session={session} info={info} units={units} close={close} />,
  });
}
