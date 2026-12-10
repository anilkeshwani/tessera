import { createSignal, For, Index, Show } from 'solid-js';
import { Button, IconButton, SettingRow, Toggle } from '@/ui/primitives';
import type { ConnectionPoint, ConnectionPointsInfo } from '../protocolAreas';
import type { DiagramSession } from '../session';
import './data.css';

/** One style entry per line; the frame drops the line breaks again, so the style round-trips byte for byte. */
const toLines = (style: string) => style.replace(/;(?!$)/g, ';\n');

function EditStyleForm(props: { session: DiagramSession; style: string; count: number; close: () => void }) {
  const [text, setText] = createSignal(toLines(props.style));
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal('');
  const apply = async () => {
    if (busy()) return;
    setBusy(true);
    setError('');
    try {
      await props.session.engine.call('setStyleSource', text());
      props.close();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form class="dialog-body dg-data-body" onSubmit={(event) => { event.preventDefault(); void apply(); }}>
      <Show when={props.count > 1}><div class="dg-data-label">Applies to {props.count} selected items.</div></Show>
      <label class="dg-data-field">
        Style
        <textarea class="text-input dg-style-source" rows={12} maxLength={100_000} spellcheck={false} autocomplete="off"
          value={text()} onInput={(event) => setText(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              void apply();
            }
          }} />
      </label>
      <Show when={error()}><div class="dg-data-error" role="alert">{error()}</div></Show>
      <div class="dialog-actions">
        <Button onClick={props.close} disabled={busy()}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={busy()}>Apply</Button>
      </div>
    </form>
  );
}

export async function openEditStyle(session: DiagramSession): Promise<void> {
  const ui = session.app.ui;
  const source = await session.engine.call('styleSource');
  if (!source) {
    ui.notice('Select a shape or connector to edit its style.');
    return;
  }
  ui.modal({
    title: 'Edit style',
    class: 'dg-data-dialog',
    content: (close) => <EditStyleForm session={session} style={source.style} count={source.count} close={close} />,
  });
}

type Draft = { x: string; y: string; dx: string; dy: string; perimeter: boolean };

const percent = (v: number) => String(+(v * 100).toFixed(4));
const toDraft = (p: ConnectionPoint): Draft => ({ x: percent(p.x), y: percent(p.y), dx: String(p.dx), dy: String(p.dy), perimeter: p.perimeter });

function readNumber(text: string, label: string, min: number, max: number): number {
  const value = text.trim() ? Number(text) : NaN;
  if (!Number.isFinite(value) || value < min || value > max) throw new Error(`${label} must be between ${min} and ${max}.`);
  return value;
}

const PREVIEW = 160;

function ConnectionPointsForm(props: { session: DiagramSession; info: ConnectionPointsInfo; close: () => void }) {
  const { info } = props;
  const [points, setPoints] = createSignal((info.custom ?? info.current).map(toDraft));
  const [custom, setCustom] = createSignal(info.custom !== null);
  const [connectable, setConnectable] = createSignal(info.connectable);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal('');

  const edit = (index: number, patch: Partial<Draft>) => {
    setCustom(true);
    setPoints((list) => list.map((p, i) => (i === index ? { ...p, ...patch } : p)));
  };
  const read = (): ConnectionPoint[] => points().map((p, i) => ({
    x: readNumber(p.x, `X of point ${i + 1}`, 0, 100) / 100,
    y: readNumber(p.y, `Y of point ${i + 1}`, 0, 100) / 100,
    dx: readNumber(p.dx, `Offset X of point ${i + 1}`, -1e6, 1e6),
    dy: readNumber(p.dy, `Offset Y of point ${i + 1}`, -1e6, 1e6),
    perimeter: p.perimeter,
  }));
  const apply = async () => {
    if (busy()) return;
    setBusy(true);
    setError('');
    try {
      await props.session.engine.call('setConnectionPoints', custom() ? read() : null, connectable());
      props.close();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  // The preview keeps the shape's proportions inside a fixed square.
  const ratio = info.width > 0 && info.height > 0 ? info.width / info.height : 1;
  const w = ratio >= 1 ? PREVIEW - 20 : (PREVIEW - 20) * ratio;
  const h = ratio >= 1 ? (PREVIEW - 20) / ratio : PREVIEW - 20;
  const ox = (PREVIEW - w) / 2;
  const oy = (PREVIEW - h) / 2;
  const scale = info.width > 0 ? w / info.width : 1;
  const dot = (p: Draft) => {
    const x = Number(p.x) / 100;
    const y = Number(p.y) / 100;
    return Number.isFinite(x) && Number.isFinite(y)
      ? { cx: ox + x * w + (Number(p.dx) || 0) * scale, cy: oy + y * h + (Number(p.dy) || 0) * scale }
      : null;
  };

  return (
    <form class="dialog-body dg-data-body" onSubmit={(event) => { event.preventDefault(); void apply(); }}>
      <svg class="dg-points-preview" role="img" aria-label="Connection points preview" width={PREVIEW} height={PREVIEW} viewBox={`0 0 ${PREVIEW} ${PREVIEW}`}>
        <rect x={ox} y={oy} width={w} height={h} style={{ fill: 'none', stroke: 'var(--text-muted)', 'stroke-dasharray': '4 3' }} />
        <For each={points()}>
          {(p) => <Show when={dot(p)}>{(d) => <circle cx={d().cx} cy={d().cy} r={4} style={{ fill: 'var(--interactive-accent)' }} />}</Show>}
        </For>
      </svg>
      <div class="dg-data-label">
        {custom() ? `${points().length} custom points.` : "The shape's default points."} X and Y run from 0 to 100 percent across the shape; offsets are in points.
      </div>
      <table class="dg-data-table" aria-label="Connection points">
        <Show when={points().length}>
          <thead><tr><th scope="col">X %</th><th scope="col">Y %</th><th scope="col">Offset X</th><th scope="col">Offset Y</th><th scope="col">Outline</th><td /></tr></thead>
        </Show>
        <tbody>
          <Index each={points()}>
            {(p, i) => (
              <tr>
                <For each={['x', 'y', 'dx', 'dy'] as const}>
                  {(key) => (
                    <td><input class="text-input" type="number" step="any" aria-label={`${{ x: 'X', y: 'Y', dx: 'Offset X', dy: 'Offset Y' }[key]} of point ${i + 1}`}
                      value={p()[key]} onInput={(event) => edit(i, { [key]: event.currentTarget.value })} /></td>
                  )}
                </For>
                <td><Toggle value={p().perimeter} onChange={(v) => edit(i, { perimeter: v })} label={`Point ${i + 1} on the outline`} /></td>
                <td><IconButton icon="trash-2" label={`Remove point ${i + 1}`}
                  onClick={() => { setCustom(true); setPoints((list) => list.filter((_, j) => j !== i)); }} /></td>
              </tr>
            )}
          </Index>
        </tbody>
      </table>
      <div class="dg-data-point-actions">
        <Button onClick={() => { setCustom(true); setPoints([...points(), { x: '50', y: '50', dx: '0', dy: '0', perimeter: true }]); }}>Add point</Button>
        <Button disabled={!custom()} onClick={() => { setCustom(false); setPoints(info.current.length && info.custom === null ? info.current.map(toDraft) : []); }}>Use default points</Button>
      </div>
      <SettingRow class="dg-data-setting" name="Connectors can attach">
        <Toggle value={connectable()} onChange={setConnectable} label="Connectors can attach" />
      </SettingRow>
      <Show when={error()}><div class="dg-data-error" role="alert">{error()}</div></Show>
      <div class="dialog-actions">
        <Button onClick={props.close} disabled={busy()}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={busy()}>Apply</Button>
      </div>
    </form>
  );
}

export async function openConnectionPoints(session: DiagramSession): Promise<void> {
  const ui = session.app.ui;
  const info = await session.engine.call('connectionPoints');
  if (!info) {
    ui.notice('Select one shape to edit its connection points.');
    return;
  }
  ui.modal({
    title: 'Edit connection points',
    class: 'dg-data-dialog',
    content: (close) => <ConnectionPointsForm session={session} info={info} close={close} />,
  });
}
