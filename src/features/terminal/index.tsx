import { createSignal, Show } from 'solid-js';
import type { App, Feature } from '@/core/app';
import { IconButton } from '@/ui/primitives/controls';
import type { TerminalSession } from './session';

const LAYOUT_KEY = 'terminal-panel';
const DEFAULT_HEIGHT = 280;
const MIN_HEIGHT = 120;

/** The integrated terminal. Desktop only: `src/features/index.ts` adds it when building for Electron. */
export const terminalFeature: Feature = {
  id: 'terminal',
  name: 'Terminal',
  core: true,
  setup(app) {
    const native = window.tesseraNative?.terminal;
    const vaultId = (app.fs as unknown as { vault?: { id?: string } }).vault?.id;
    if (!native || !vaultId) return;

    const [open, setOpen] = createSignal(false);
    const [title, setTitle] = createSignal('');
    // Lives outside the component, so the session survives a layout that unmounts the panel.
    const host = document.createElement('div');
    host.className = 'term-host';
    let session: TerminalSession | null = null;
    let starting: Promise<void> | null = null;
    let disposed = false;
    let startedAt = 0;

    const focused = () => host.contains(document.activeElement);
    const hide = () => {
      const hadFocus = focused();
      setOpen(false);
      if (hadFocus) app.workspace.activeEditor()?.focus();
    };
    const end = () => {
      const s = session;
      session = null;
      hide();
      setTitle('');
      s?.dispose();
    };
    const start = async () => {
      try {
        const { startSession } = await import('./session');
        if (disposed) return;
        startedAt = Date.now();
        const s = await startSession({
          native,
          vaultId,
          host,
          isMac: app.platform.isMac,
          onTitle: setTitle,
          onExit: (code) => {
            // A shell that dies at once would otherwise look like a panel that refuses to open.
            if (code !== 0 && Date.now() - startedAt < 2000) app.ui.notice(`The shell exited with code ${code}`, { kind: 'error' });
            end();
          },
        });
        if (disposed) s.dispose();
        else session = s;
      } catch (err) {
        setOpen(false);
        app.ui.notice(`The terminal could not start: ${(err as Error).message}`, { kind: 'error' });
      }
    };
    const show = async () => {
      setOpen(true);
      if (!session) await (starting ??= start().finally(() => (starting = null)));
      if (open()) session?.focus();
    };

    const running = (run: () => void) => (checking: boolean) => {
      if (!session || !open()) return false;
      if (!checking) run();
      return true;
    };
    const offs = [
      app.commands.register({
        id: 'terminal:toggle',
        name: 'Toggle terminal',
        icon: 'terminal',
        check: (checking) => {
          if (app.workspace.isMobile()) return false;
          // As in VS Code, the key moves focus into an open terminal first and hides it from there.
          if (!checking) void (open() && (focused() || starting) ? hide() : show());
          return true;
        },
      }),
      app.commands.register({ id: 'terminal:clear', name: 'Clear terminal', icon: 'terminal', check: running(() => session?.clear()) }),
      app.commands.register({ id: 'terminal:kill', name: 'Kill terminal', icon: 'trash-2', check: running(end) }),
      app.workspace.registerBottomPanel(() => <TerminalPanel app={app} host={host} open={open()} title={title()} onHide={hide} onKill={end} />),
    ];
    return () => {
      disposed = true;
      for (const off of offs) off();
      session?.dispose();
      session = null;
    };
  },
};

function TerminalPanel(props: { app: App; host: HTMLElement; open: boolean; title: string; onHide: () => void; onKill: () => void }) {
  const [height, setHeight] = createSignal(props.app.settings.data<{ height?: number }>(LAYOUT_KEY, {}).height ?? DEFAULT_HEIGHT);
  let el!: HTMLElement;
  const save = (h: number) => {
    setHeight(h);
    props.app.settings.setData(LAYOUT_KEY, { height: h });
  };
  const onDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const handle = e.currentTarget as HTMLElement;
    const startY = e.clientY;
    const startH = el.offsetHeight;
    const max = el.parentElement!.clientHeight * 0.8;
    let h = startH;
    let raf = 0;
    const apply = () => {
      raf = 0;
      el.style.height = `${h}px`;
    };
    const move = (ev: PointerEvent) => {
      h = Math.round(Math.max(MIN_HEIGHT, Math.min(max, startH + startY - ev.clientY)));
      raf ||= requestAnimationFrame(apply);
    };
    const up = () => {
      cancelAnimationFrame(raf);
      apply();
      handle.classList.remove('is-dragging');
      document.body.classList.remove('is-resizing-row');
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
      if (h !== startH) save(h);
    };
    handle.setPointerCapture(e.pointerId);
    handle.classList.add('is-dragging');
    document.body.classList.add('is-resizing-row');
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  };
  return (
    <section ref={el} class="term-panel" classList={{ 'is-hidden': !props.open }} style={{ height: `${height()}px` }} aria-label="Terminal">
      <div class="ws-resizer is-row" onPointerDown={onDown} onDblClick={() => save(DEFAULT_HEIGHT)} role="separator" aria-orientation="horizontal" />
      <div class="term-tile">
        <div class="term-head">
          <span class="term-title">Terminal<Show when={props.title}>{` · ${props.title}`}</Show></span>
          <IconButton icon="trash-2" label="Kill terminal" onClick={() => props.onKill()} />
          <IconButton icon="x" label="Hide terminal" onClick={() => props.onHide()} />
        </div>
        <div class="term-body">{props.host}</div>
      </div>
    </section>
  );
}
