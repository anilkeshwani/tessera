import { createEffect, createRoot, createSignal, For, Show, type JSX } from 'solid-js';
import type { App } from '@/core/app';
import { wsOf } from '@/ui/shell/leafMenu';
import { cursorFigures, formatSaveAge, LatencyRing, saveAgeRefreshMs, sparkHeights, vaultFigures, type CursorFigures, type VaultFigures } from './readoutModel';

const fmt = new Intl.NumberFormat();
const SPARK_BARS = 12;
/** The band repaints at most four times a second, whatever the typing rate. */
const RENDER_MS = 250;

interface Figures {
  cursor: CursorFigures | null;
  links: number | null;
  vault: VaultFigures | null;
  latency: number | null;
  spark: number[];
  saved: { figure: string; unit: string } | null;
}

/**
 * Starts the key-to-paint probe: the keydown's own timestamp, then one animation frame and a
 * message-channel task, which runs after that frame is committed. It only records numbers; the
 * band reads them on its own schedule, so nothing here runs on the editor's input path.
 */
export function startLatencyProbe(ring: LatencyRing, onSample: () => void, target: Window = window): () => void {
  const ch = new MessageChannel();
  let pending = -1;
  ch.port1.onmessage = () => {
    if (pending < 0) return;
    ring.push(performance.now() - pending);
    pending = -1;
    onSample();
  };
  const onKey = (e: KeyboardEvent) => {
    // One probe per frame: keys that arrive before it paints share that frame.
    if (pending >= 0 || e.key === 'Meta' || e.key === 'Control' || e.key === 'Shift' || e.key === 'Alt') return;
    pending = e.timeStamp;
    requestAnimationFrame(() => ch.port2.postMessage(0));
  };
  target.addEventListener('keydown', onKey, { capture: true, passive: true });
  return () => {
    target.removeEventListener('keydown', onKey, { capture: true });
    ch.port1.close();
  };
}

/**
 * `statusBar: readout`. The stylesheet turns the status bar into a band and orders the cells; this
 * adds the figures no feature reports yet: cursor, selection, links, key-to-paint latency and save
 * age. Word count, Git and every other feature's item stay as they are.
 */
export function installReadout(app: App): () => void {
  const ws = wsOf(app);
  const ring = new LatencyRing(60);
  const [figs, setFigs] = createSignal<Figures>({ cursor: null, links: null, vault: null, latency: null, spark: [], saved: null });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastRender = 0;
  let timerDue = 0;
  let cachedVault: VaultFigures | undefined;

  const read = (): Figures => {
    // Reading view has no caret or selection, but the hidden editor keeps the last ones.
    const reading = (ws.activeLeaf()?.viewState().state as { mode?: string } | undefined)?.mode === 'reading';
    const ed = reading ? null : ws.activeEditor();
    const path = ws.activeFile();
    const latency = ring.latest();
    const cache = path ? app.metadata.getCache(path) : undefined;
    const mtime = path ? app.vault.get(path)?.stat.mtime : undefined;
    return {
      cursor: ed ? cursorFigures(ed.cm.state) : null,
      links: cache ? cache.links.length + cache.embeds.length : null,
      // Without a note (graph, search, empty tab) the band reports the vault instead.
      vault: path
        ? null
        : (cachedVault ??= vaultFigures(app.vault.markdownFiles().map((f) => f.path), app.metadata.resolvedLinks)),
      latency: latency === null ? null : Math.round(latency),
      spark: sparkHeights(ring.last(SPARK_BARS)),
      saved: mtime ? formatSaveAge(Date.now() - mtime) : null,
    };
  };

  const render = () => {
    timer = undefined;
    lastRender = performance.now();
    setFigs(read());
    // The save age keeps ticking without input, slower as it grows.
    const path = ws.activeFile();
    const mtime = path ? app.vault.get(path)?.stat.mtime : undefined;
    if (mtime && !document.hidden) {
      const wait = saveAgeRefreshMs(Date.now() - mtime);
      timerDue = performance.now() + wait;
      timer = setTimeout(render, wait);
    }
  };

  // Any change asks for a render no sooner than RENDER_MS after the last one.
  const dirty = () => {
    const due = Math.max(performance.now(), lastRender + RENDER_MS);
    if (timer !== undefined && timerDue <= due) return;
    clearTimeout(timer);
    timerDue = due;
    timer = setTimeout(render, due - performance.now());
  };

  const offs: (() => void)[] = [];
  const invalidateVault = () => {
    cachedVault = undefined;
    dirty();
  };
  offs.push(startLatencyProbe(ring, dirty));
  const onPointer = () => dirty();
  window.addEventListener('pointerup', onPointer, { capture: true, passive: true });
  offs.push(() => window.removeEventListener('pointerup', onPointer, { capture: true }));
  const onVisible = () => !document.hidden && dirty();
  document.addEventListener('visibilitychange', onVisible);
  offs.push(() => document.removeEventListener('visibilitychange', onVisible));
  offs.push(app.vault.on('modify', dirty));
  for (const event of ['create', 'delete', 'rename', 'loaded'] as const) offs.push(app.vault.on(event, invalidateVault));
  offs.push(app.metadata.on('changed', (p) => p === ws.activeFile() && dirty()));
  offs.push(app.metadata.on('resolved', invalidateVault));
  offs.push(app.commands.on('executed', dirty));
  offs.push(
    createRoot((dispose) => {
      createEffect(() => {
        ws.activeEditor();
        ws.activeFile();
        ws.activeLeaf()?.viewState();
        dirty();
      });
      return dispose;
    }),
  );

  const item = (id: string, order: number, component: () => JSX.Element) => offs.push(ws.registerStatusBarItem({ id, order, component }));
  item('readout:cursor', -20, () => (
    <Show when={figs().cursor}>
      {(c) => (
        <span class="ro-cell">
          Ln <span class="ro-fig">{fmt.format(c().line)}</span> Col <span class="ro-fig">{fmt.format(c().col)}</span>
        </span>
      )}
    </Show>
  ));
  item('readout:selection', -19, () => (
    <Show when={figs().cursor}>
      {(c) => (
        <span class="ro-cell">
          selected <span class="ro-fig">{fmt.format(c().selected)}</span>
        </span>
      )}
    </Show>
  ));
  item('readout:spacer', -10, () => <span class="ro-spacer" aria-hidden="true" />);
  item('readout:links', 60, () => (
    <Show when={figs().links !== null}>
      <span class="ro-cell">
        <span class="ro-fig">{fmt.format(figs().links!)}</span> {figs().links === 1 ? 'link' : 'links'}
      </span>
    </Show>
  ));
  item('readout:vault', 59, () => (
    <Show when={figs().vault}>
      {(v) => (
        <span class="ro-cell" title="Notes in the vault and unique resolved source-target links between distinct notes">
          <span class="ro-fig">{fmt.format(v().notes)}</span> {v().notes === 1 ? 'note' : 'notes'} <span class="ro-fig">{fmt.format(v().links)}</span> {v().links === 1 ? 'link' : 'links'}
        </span>
      )}
    </Show>
  ));
  item('readout:latency', 61, () => (
    <Show when={figs().latency !== null}>
      <span class="ro-cell" title="Time from the last key press to the next painted frame">
        key to paint{' '}
        <span class="ro-spark" aria-hidden="true">
          <For each={figs().spark}>{(h) => <i style={{ height: `${h}%` }} />}</For>
        </span>
        <span class="ro-fig">{figs().latency}</span> ms
      </span>
    </Show>
  ));
  item('readout:saved', 62, () => (
    <Show when={figs().saved}>
      {(s) => (
        <span class="ro-cell">
          saved <span class="ro-fig">{s().figure}</span> {s().unit} ago
        </span>
      )}
    </Show>
  ));

  render();
  return () => {
    clearTimeout(timer);
    for (const off of offs.splice(0).reverse()) off();
  };
}
