import { createEffect, createRoot } from 'solid-js';
import { isEditableElement } from '@/core/keybindings/context';
import { watchLayout } from '@/core/skin/layout';
import { iconMarkup } from '@/ui/icons';
import { platform } from '@/platform/platform';
import { vaultWasOpened } from './sessionState';
import { decorateStartScreen } from './vaultMosaic';

declare const __APP_VERSION__: string | undefined;

/** What `src/ui/StartScreen.tsx` hands over: its own state and actions, so this module carries no copy of them. */
export interface StartScreenContext {
  /** Page time at which the first start screen mounted, in ms. */
  launchAt: number;
  /** Vaults in the list, or undefined while it loads. */
  vaultCount: () => number | undefined;
  /** True while an action runs or a dialog is open: the shortcuts do nothing. */
  blocked: () => boolean;
  /** Opens a folder as a vault; undefined where the host cannot pick one. */
  open: (() => void) | undefined;
  create: () => void;
}

/** Only a start screen reached at launch shows how long launch took; one reached after a vault was open (Switch vault) has no launch figure. */
const LAUNCH_WINDOW_MS = 15_000;

const version = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '0.1.0';
const LEDE = 'Each tile is a note, colored by folder. Brighter tiles changed this week.';
const NOTE = 'Each vault is a folder of plain Markdown files.';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string, ...kids: Node[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  e.append(...kids);
  return e;
}

/** One row of the console readout. */
const stat = (label: string, value: string) => el('div', '', undefined, el('dt', '', label), el('dd', '', value));

/** The shortcut printed on an action; hidden from assistive tech because the button carries `aria-keyshortcuts`. */
function keycaps(keys: string[]): Node[] {
  const caps = [el('span', 'start-leader'), el('span', 'start-keys', undefined, ...keys.map((k) => el('kbd', 'start-key', k)))];
  for (const c of caps) c.setAttribute('aria-hidden', 'true');
  return caps;
}

/**
 * Adds the markup only the skin start screens show (version line, readout row, footer, lede, hint,
 * keycaps and shortcuts) while `startScreen` is off its default, and the vault notes and tiles of
 * `vaultMosaic.ts`. The default layout never loads this module. Until it mounts, the stylesheet keeps
 * the panel transparent (start.css) so nothing shifts when the markup arrives.
 */
export function mountStartScreenSkin(panel: HTMLElement, ctx: StartScreenContext): () => void {
  let teardown: (() => void) | undefined;
  const off = watchLayout('startScreen', (layout) => {
    teardown?.();
    teardown = layout === 'standard' ? undefined : decorate(panel, ctx, layout);
    panel.dataset.skinReady = '';
  });
  return () => {
    off();
    teardown?.();
    delete panel.dataset.skinReady;
  };
}

function decorate(panel: HTMLElement, ctx: StartScreenContext, layout: string): () => void {
  const added: Element[] = [];
  const add = (anchor: Element | null | undefined, where: 'append' | 'before' | 'after', node: Element) => {
    if (!anchor) return;
    anchor[where](node);
    added.push(node);
  };
  const status = panel.querySelector('.start-status');
  add(panel.querySelector('.start-brand'), 'append', el('p', 'start-version', `Version ${version}`));

  const launchMs = !vaultWasOpened() && ctx.launchAt <= LAUNCH_WINDOW_MS ? Math.round(ctx.launchAt) : null;
  const readout = el('dl', 'start-readout', undefined, stat('Version', version), ...(launchMs === null ? [] : [stat('Ready in', `${launchMs} ms`)]));
  const note = el('span', 'start-note');
  const foot = el('footer', 'start-foot', undefined, el('span', 'start-foot-version', `Version ${version}`), note);
  note.innerHTML = `<svg class="icon " width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${iconMarkup('info')}</svg>`;
  note.append(NOTE);
  add(status, 'before', readout);
  add(status, 'before', foot);

  // The recent list exists only once the vaults load, and again after the last one is removed and another added.
  const recent = () => {
    for (const section of panel.querySelectorAll('.start-recent')) {
      if (section.querySelector('.start-lede')) continue;
      const head = section.querySelector('.start-recent-head');
      add(head, 'append', el('span', 'start-hint', '↑↓ choose, ↵ open'));
      head?.querySelector('.start-hint')?.setAttribute('aria-hidden', 'true');
      add(head, 'after', el('p', 'start-lede', LEDE));
    }
  };
  recent();
  const mo = new MutationObserver(recent);
  mo.observe(panel, { childList: true, subtree: true });

  // The Vaults figure follows the list and is absent until the list has loaded.
  let vaults: HTMLElement | null = null;
  const stopCount = createRoot((dispose) => {
    createEffect(() => {
      const n = ctx.vaultCount();
      if (n === undefined) return;
      if (!vaults) readout.append((vaults = stat('Vaults', '')));
      vaults.querySelector('dd')!.textContent = String(n);
    });
    return dispose;
  });

  // Only the layouts that print the shortcuts on screen answer to them.
  const keyed = layout === 'title-page' || layout === 'console';
  const meta = platform.isMac ? 'Meta' : 'Control';
  const keyActions: Record<string, (() => void) | undefined> = { o: ctx.open, n: ctx.create };
  let onKey: ((e: KeyboardEvent) => void) | undefined;
  if (keyed) {
    for (const button of panel.querySelectorAll<HTMLElement>('[data-start-key]')) {
      const key = button.dataset.startKey!;
      button.append(...keycaps([platform.isMac ? '⌘' : 'Ctrl', key]));
      button.setAttribute('aria-keyshortcuts', `${meta}+${key}`);
      added.push(...button.querySelectorAll('.start-leader, .start-keys'));
    }
    onKey = (e) => {
      if (ctx.blocked() || isEditableElement(e.target instanceof Element ? e.target : null) || e.altKey || e.defaultPrevented || e.shiftKey || !(platform.isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey)) return;
      const act = keyActions[e.key.toLowerCase()];
      if (!act) return;
      act();
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
  }

  const stopDecor = decorateStartScreen(panel, layout);
  return () => {
    stopDecor();
    mo.disconnect();
    stopCount();
    if (onKey) window.removeEventListener('keydown', onKey);
    for (const e of added) e.remove();
    for (const button of panel.querySelectorAll('[aria-keyshortcuts]')) button.removeAttribute('aria-keyshortcuts');
  };
}
