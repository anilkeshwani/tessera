import { createSignal, For, onCleanup, onMount } from 'solid-js';
import { SettingRow, Toggle } from '@/ui/primitives';
import type { DiagramSession } from '../session';
import './templates.css';

type Point = { x: number; y: number };
const SIDE = 10;
const indices = Array.from({ length: SIDE }, (_, i) => i + 1);

export function openTablePicker(session: DiagramSession, anchor: Point | null, at: Point | null): void {
  session.app.ui.modal({
    title: 'Insert table',
    class: 'dg-table-picker',
    content: (close) => <TablePicker session={session} anchor={anchor} at={at} close={close} />,
  });
}

function TablePicker(props: { session: DiagramSession; anchor: Point | null; at: Point | null; close: () => void }) {
  const [rows, setRows] = createSignal(1);
  const [cols, setCols] = createSignal(1);
  const [title, setTitle] = createSignal(false);
  const [container, setContainer] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const buttons: HTMLButtonElement[][] = indices.map(() => []);
  let body!: HTMLDivElement;

  onMount(() => {
    buttons[0][0].focus();
    const anchor = props.anchor;
    const modal = body.closest<HTMLElement>('.dg-table-picker');
    if (!anchor || !modal) return;
    const position = () => {
      const gap = Number.parseFloat(getComputedStyle(body).paddingLeft) || 0;
      const x = Math.max(gap, Math.min(anchor.x, window.innerWidth - modal.offsetWidth - gap));
      const y = Math.max(gap, Math.min(anchor.y + gap, window.innerHeight - modal.offsetHeight - gap));
      modal.style.setProperty('--dg-picker-x', `${x}px`);
      modal.style.setProperty('--dg-picker-y', `${y}px`);
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(modal);
    window.addEventListener('resize', position);
    onCleanup(() => {
      observer.disconnect();
      window.removeEventListener('resize', position);
    });
  });

  const choose = async (r: number, c: number) => {
    if (busy()) return;
    const { session } = props;
    setBusy(true);
    try {
      await session.engine.call('insertTableShape', { rows: r, cols: c, title: title(), container: container() }, props.at);
      props.close();
      session.engine.focus();
    } catch (error) {
      session.app.ui.notice((error as Error).message, { kind: 'error' });
      setBusy(false);
    }
  };

  const pointAt = (r: number, c: number) => {
    setRows(r);
    setCols(c);
  };

  const onKey = (e: KeyboardEvent) => {
    const delta = {
      ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0],
    }[e.key as 'ArrowLeft'];
    if (e.key === 'Enter') {
      e.preventDefault();
      void choose(rows(), cols());
    } else if (delta) {
      e.preventDefault();
      const r = Math.max(1, Math.min(SIDE, rows() + delta[0]));
      const c = Math.max(1, Math.min(SIDE, cols() + delta[1]));
      pointAt(r, c);
      buttons[r - 1][c - 1].focus();
    }
  };

  return (
    <div class="dg-table-picker-body" ref={body} aria-busy={busy()}>
      <div class="dg-table-count" aria-live="polite">{rows()} × {cols()}</div>
      <div class="dg-table-grid" role="grid" aria-label="Table size" onKeyDown={onKey}>
        <For each={indices}>
          {(r) => <div class="dg-table-grid-row" role="row">
            <For each={indices}>
              {(c) => <div role="gridcell" aria-selected={r === rows() && c === cols()}>
                <button
                  type="button"
                  class="dg-table-square"
                  classList={{ 'is-highlighted': r <= rows() && c <= cols() }}
                  aria-label={`${r} rows by ${c} columns`}
                  tabindex={r === rows() && c === cols() ? 0 : -1}
                  ref={(el) => { buttons[r - 1][c - 1] = el; }}
                  onPointerEnter={(e) => { if (e.pointerType === 'mouse') pointAt(r, c); }}
                  onFocus={() => pointAt(r, c)}
                  onClick={() => void choose(r, c)}
                />
              </div>}
            </For>
          </div>}
        </For>
      </div>
      <SettingRow name="Title row"><Toggle label="Title row" value={title()} onChange={setTitle} /></SettingRow>
      <SettingRow name="Inside a container"><Toggle label="Inside a container" value={container()} onChange={setContainer} /></SettingRow>
    </div>
  );
}
