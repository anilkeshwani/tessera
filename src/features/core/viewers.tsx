import { createResource, createSignal, For, onCleanup, Show } from 'solid-js';
import type { App, Feature } from '@/core/app';
import { AUDIO_EXTS, IMAGE_EXTS, PDF_EXTS, VIDEO_EXTS, basename, stem } from '@/core/path';
import type { ViewProps } from '@/ui/api';
import { hotkeyLabel } from '@/core/commands';
import { Icon } from '@/ui/Icon';
import { revealInOs } from './fileActions';

/** Loads a resource URL for the leaf's file and revokes blob URLs on unmount. */
function useResource(app: App, props: ViewProps) {
  const [url] = createResource(
    () => props.leaf.viewState().file,
    async (p) => app.vault.resourceUrl(p),
  );
  onCleanup(() => {
    const u = url();
    if (u?.startsWith('blob:')) URL.revokeObjectURL(u);
  });
  return url;
}

function ImageView(props: ViewProps & { app: App }) {
  const url = useResource(props.app, props);
  const [scale, setScale] = createSignal(1);
  const [fit, setFit] = createSignal(true);
  const [pan, setPan] = createSignal({ x: 0, y: 0 });
  let frame!: HTMLDivElement;
  const zoomBy = (f: number) => {
    setFit(false);
    setScale((s) => Math.max(0.1, Math.min(8, s * f)));
  };
  const reset = () => {
    setFit(true);
    setScale(1);
    setPan({ x: 0, y: 0 });
  };
  const onWheel = (e: WheelEvent) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    zoomBy(e.deltaY < 0 ? 1.1 : 1 / 1.1);
  };
  const onDown = (e: PointerEvent) => {
    if (fit() || e.button !== 0) return;
    const start = { x: e.clientX, y: e.clientY };
    const origin = pan();
    frame.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => setPan({ x: origin.x + ev.clientX - start.x, y: origin.y + ev.clientY - start.y });
    const up = () => {
      frame.removeEventListener('pointermove', move);
      frame.removeEventListener('pointerup', up);
    };
    frame.addEventListener('pointermove', move);
    frame.addEventListener('pointerup', up);
  };
  return (
    <div class="vw-media vw-image" classList={{ 'is-fit': fit() }}>
      <div ref={frame} class="vw-image-frame" onWheel={onWheel} onPointerDown={onDown} onDblClick={() => (fit() ? zoomBy(2) : reset())}>
        <Show when={url()}>
          <img
            src={url()}
            alt={basename(props.leaf.viewState().file ?? '')}
            draggable={false}
            style={fit() ? undefined : { transform: `translate(${pan().x}px, ${pan().y}px) scale(${scale()})` }}
          />
        </Show>
      </div>
      <div class="vw-zoom-bar">
        <button type="button" class="icon-btn" aria-label="Zoom out" onClick={() => zoomBy(1 / 1.25)}><Icon name="zoom-out" /></button>
        <button type="button" class="vw-zoom-label" onClick={reset}>{fit() ? 'Fit' : `${Math.round(scale() * 100)}%`}</button>
        <button type="button" class="icon-btn" aria-label="Zoom in" onClick={() => zoomBy(1.25)}><Icon name="zoom-in" /></button>
      </div>
    </div>
  );
}

function AudioView(props: ViewProps & { app: App }) {
  const url = useResource(props.app, props);
  return (
    <div class="vw-media vw-audio">
      <div class="vw-audio-card">
        <Icon name="audio-lines" size={32} />
        <div class="vw-audio-name">{basename(props.leaf.viewState().file ?? '')}</div>
        <Show when={url()}>
          <audio controls src={url()} preload="metadata" />
        </Show>
      </div>
    </div>
  );
}

function VideoView(props: ViewProps & { app: App }) {
  const url = useResource(props.app, props);
  return (
    <div class="vw-media vw-video">
      <Show when={url()}>
        <video controls src={url()} preload="metadata" />
      </Show>
    </div>
  );
}

function PdfView(props: ViewProps & { app: App }) {
  const url = useResource(props.app, props);
  return (
    <div class="vw-media vw-pdf">
      <Show when={url()}>
        <iframe src={url()} title={basename(props.leaf.viewState().file ?? '')} />
      </Show>
    </div>
  );
}

function UnsupportedView(props: ViewProps & { app: App }) {
  const file = () => props.leaf.viewState().file ?? '';
  const reveal = () => revealInOs(props.app, file());
  return (
    <div class="vw-center">
      <div class="vw-card">
        <Icon name="file-question" size={28} />
        <h3>{basename(file()) || 'Nothing to show'}</h3>
        <p>Tessera cannot display this kind of file.</p>
        <Show when={reveal()}>
          <button type="button" class="btn btn-default" onClick={() => reveal()!()}>
            {props.app.platform.isMac ? 'Reveal in Finder' : 'Show in system explorer'}
          </button>
        </Show>
      </div>
    </div>
  );
}

function EmptyView(props: ViewProps & { app: App }) {
  const app = props.app;
  const label = (id: string) => {
    const h = app.commands.hotkeysFor(id)[0];
    return h ? hotkeyLabel(h) : '';
  };
  const actions = [
    { id: 'app:new-note', label: 'Create new note', icon: 'square-pen' },
    { id: 'switcher:open', label: 'Go to file', icon: 'file-search' },
    { id: 'command-palette:open', label: 'Run a command', icon: 'command' },
    { id: 'workspace:close', label: 'Close this tab', icon: 'x' },
  ];
  const recent = () => app.workspace.recentFiles().filter((p) => app.vault.exists(p)).slice(0, 5);
  return (
    <div class="vw-empty">
      <div class="vw-empty-inner">
        <div class="vw-empty-actions">
          <For each={actions}>
            {(a) => (
              <button type="button" class="vw-empty-action" onClick={() => app.commands.execute(a.id)}>
                <Icon name={a.icon} size={16} />
                <span>{a.label}</span>
                <kbd class="kbd">{label(a.id)}</kbd>
              </button>
            )}
          </For>
        </div>
        <Show when={recent().length}>
          <div class="vw-empty-recent">
            <div class="vw-empty-heading">Recent</div>
            <For each={recent()}>
              {(p) => (
                <button type="button" class="vw-empty-file" onClick={() => void app.workspace.openFile(p)}>
                  <Icon name="file-text" size={15} />
                  <span>{stem(p)}</span>
                </button>
              )}
            </For>
          </div>
        </Show>
      </div>
    </div>
  );
}

export const viewersFeature: Feature = {
  id: 'viewers',
  name: 'File viewers',
  description: 'Images, audio, video and PDF files open in their own views.',
  core: true,
  setup(app) {
    const ws = app.workspace;
    const offs = [
      ws.registerView({ type: 'empty', icon: 'file', title: () => 'New tab', component: (p) => <EmptyView {...p} app={app} /> }),
      ws.registerView({ type: 'image', icon: 'image', extensions: [...IMAGE_EXTS], component: (p) => <ImageView {...p} app={app} /> }),
      ws.registerView({ type: 'audio', icon: 'audio-lines', extensions: [...AUDIO_EXTS].filter((e) => e !== 'webm'), component: (p) => <AudioView {...p} app={app} /> }),
      ws.registerView({ type: 'video', icon: 'video', extensions: [...VIDEO_EXTS], component: (p) => <VideoView {...p} app={app} /> }),
      ws.registerView({ type: 'pdf', icon: 'file-text', extensions: [...PDF_EXTS], component: (p) => <PdfView {...p} app={app} /> }),
      ws.registerView({ type: 'unsupported', icon: 'file-question', component: (p) => <UnsupportedView {...p} app={app} /> }),
    ];
    return () => offs.forEach((o) => o());
  },
};
