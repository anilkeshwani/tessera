import { FitAddon } from '@xterm/addon-fit';
import { WebglAddon } from '@xterm/addon-webgl';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import type { TesseraNative } from '@/platform/tesseraNative';
import { macLineKey } from './keys';
import { readAppearance } from './theme';

export interface TerminalSession {
  focus(): void;
  clear(): void;
  /** Ends the shell and removes the terminal. */
  dispose(): void;
}

export interface SessionOptions {
  native: NonNullable<TesseraNative['terminal']>;
  vaultId: string;
  /** Element the terminal fills. It may be detached and attached again while the session lives. */
  host: HTMLElement;
  isMac: boolean;
  onExit(code: number): void;
  onTitle(title: string): void;
}

const RESIZE_MS = 40;
let lastId = 0;

/** Starts a shell and draws it into `host`. This module holds the xterm import, so load it with `import()`. */
export async function startSession(o: SessionOptions): Promise<TerminalSession> {
  const { native, host } = o;
  const id = ++lastId;
  const look = readAppearance(host);
  // Cell sizes are measured once at open, so a bundled font has to be ready by then.
  await document.fonts.load(`${look.fontSize}px ${look.fontFamily}`).catch(() => {});

  const term = new Terminal({
    ...look,
    allowProposedApi: false,
    cursorBlink: true,
    lineHeight: 1.2,
    // Keeps colors chosen for a dark background readable in light themes.
    minimumContrastRatio: 4.5,
    scrollback: 10_000,
    macOptionClickForcesSelection: true,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(host);
  try {
    const gl = new WebglAddon();
    gl.onContextLoss(() => gl.dispose());
    term.loadAddon(gl);
  } catch {
    // Without WebGL xterm keeps its DOM renderer.
  }
  fit.fit();

  term.attachCustomKeyEventHandler((e) => {
    // Ctrl+C and Ctrl+V belong to the shell, so off macOS copy and paste take Shift, as in other terminals.
    if (!o.isMac && e.ctrlKey && e.shiftKey && !e.altKey && ['c', 'v'].includes(e.key.toLowerCase())) {
      // Paste is left to Chromium, whose own Ctrl+Shift+V sends xterm a paste event.
      if (e.key.toLowerCase() === 'v') return false;
      e.preventDefault();
      if (e.type === 'keydown' && term.hasSelection()) void navigator.clipboard.writeText(term.getSelection());
      return false;
    }
    const bytes = o.isMac && e.type === 'keydown' ? macLineKey(e) : null;
    if (bytes === null) return true;
    e.preventDefault();
    term.input(bytes);
    return false;
  });

  const offs = [
    native.onData((from, data) => {
      if (from === id) term.write(data, () => native.ack(id, data.length));
    }),
    native.onExit((from, code) => {
      if (from === id) o.onExit(code);
    }),
  ];
  term.onData((data) => native.write(id, data));
  term.onResize(({ cols, rows }) => native.resize(id, cols, rows));
  term.onTitleChange(o.onTitle);

  let resizeTimer: ReturnType<typeof setTimeout> | undefined;
  const ro = new ResizeObserver(() => {
    clearTimeout(resizeTimer);
    // A hidden panel has no size; fitting to it would squeeze the shell to a few columns.
    resizeTimer = setTimeout(() => host.clientHeight > 0 && fit.fit(), RESIZE_MS);
  });
  ro.observe(host);

  let frame = 0;
  const restyle = () => {
    frame = 0;
    if (!host.isConnected) return;
    Object.assign(term.options, readAppearance(host));
    if (host.clientHeight > 0) fit.fit();
  };
  // Themes, dark mode, accents and snippets all land as attributes on the roots or as style elements in the head.
  const mo = new MutationObserver(() => (frame ||= requestAnimationFrame(restyle)));
  for (const el of [document.documentElement, document.body]) mo.observe(el, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] });
  mo.observe(document.head, { childList: true, subtree: true, characterData: true });

  const dispose = () => {
    clearTimeout(resizeTimer);
    cancelAnimationFrame(frame);
    ro.disconnect();
    mo.disconnect();
    for (const off of offs) off();
    native.kill(id);
    term.dispose();
    host.replaceChildren();
  };
  try {
    await native.start(id, o.vaultId, term.cols, term.rows);
  } catch (err) {
    dispose();
    throw err;
  }
  return { focus: () => term.focus(), clear: () => term.clear(), dispose };
}
