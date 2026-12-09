import { createSignal, For, lazy, onCleanup, onMount, Show, Suspense, type Accessor, type JSX } from 'solid-js';
import { Portal } from 'solid-js/web';
import type { MenuItem, ModalHandle, SuggestOptions, UiApi } from '../api';
import { Icon } from '../Icon';
import { Button } from './controls';
import { TooltipLayer, hideTooltip } from './Tooltip';

const ContextMenu = lazy(() => import('./Menu').then(m => ({ default: m.ContextMenu })));
const SheetMenu = lazy(() => import('./Menu').then(m => ({ default: m.SheetMenu })));
// Suggest dialogs open on interaction; `preloadUi` fetches the code after the first frame, so they still open at once.
const SuggestView = lazy(() => import('./Suggest').then(m => ({ default: m.SuggestView as (props: { opts: SuggestOptions<unknown>; close: () => void }) => JSX.Element })));

/** Fetches dialog code that the first frame does not need. */
export function preloadUi(): void {
  void SuggestView.preload();
}

interface Notice {
  id: number;
  message: string;
  kind: 'info' | 'error';
  leaving: boolean;
}

interface ModalEntry {
  id: number;
  title?: string;
  class?: string;
  content: (close: () => void) => JSX.Element;
  close: () => void;
  /** Element focused before the modal opened, restored on close. */
  restore: HTMLElement | null;
}

let nextId = 1;

type MenuState = { items: MenuItem[]; x: number; y: number; title?: string; trigger?: HTMLElement };

const TRIGGER = 'button, [role="button"], [aria-haspopup]';

/**
 * The button that opened a menu, so pressing it again can close the menu. Context-menu events have
 * none. Callers often pass bare coordinates, so the dispatching event or the focused button stands in.
 */
function menuTrigger(at: MouseEvent | { x: number; y: number }): HTMLElement | undefined {
  const ev = at instanceof Event ? at : (window.event as Event | undefined);
  if (ev?.type === 'contextmenu') return undefined;
  const fromEvent = ev?.target instanceof Element ? ev.target.closest<HTMLElement>(TRIGGER) : null;
  if (fromEvent) return fromEvent;
  const active = document.activeElement;
  return active instanceof HTMLElement && active.matches(TRIGGER) ? active : undefined;
}

/**
 * The shell's implementation of `UiApi`. One instance per window; the start screen and
 * every opened vault share it. Render `<UiLayer ui={...}/>` once.
 */
export class UiImpl implements UiApi {
  readonly notices: Accessor<Notice[]>;
  private setNotices: (fn: (n: Notice[]) => Notice[]) => void;
  readonly modals: Accessor<ModalEntry[]>;
  private setModals: (fn: (m: ModalEntry[]) => ModalEntry[]) => void;
  readonly menuState: Accessor<MenuState | null>;
  readonly setMenuState: (v: MenuState | null) => void;
  /** Mobile layout flag; the workspace replaces it with its own. */
  isMobile: Accessor<boolean> = () => window.matchMedia('(max-width: 700px)').matches;
  /** Set by the workspace once a vault is open. */
  settingsOpener: ((tabId?: string) => void) | null = null;

  constructor() {
    const [notices, setNotices] = createSignal<Notice[]>([]);
    this.notices = notices;
    this.setNotices = setNotices;
    const [modals, setModals] = createSignal<ModalEntry[]>([]);
    this.modals = modals;
    this.setModals = setModals;
    const [menu, setMenu] = createSignal<MenuState | null>(null);
    this.menuState = menu;
    this.setMenuState = setMenu;
  }

  notice(message: string, opts?: { timeout?: number; kind?: 'info' | 'error' }): void {
    const id = nextId++;
    const kind = opts?.kind ?? 'info';
    this.setNotices((n) => [...n.slice(-4), { id, message, kind, leaving: false }]);
    const timeout = opts?.timeout ?? (kind === 'error' ? 7000 : 3500);
    if (timeout > 0) setTimeout(() => this.dismissNotice(id), timeout);
  }

  dismissNotice(id: number): void {
    this.setNotices((n) => n.map((x) => (x.id === id ? { ...x, leaving: true } : x)));
    setTimeout(() => this.setNotices((n) => n.filter((x) => x.id !== id)), 160);
  }

  menu(items: MenuItem[], at: MouseEvent | { x: number; y: number }, title?: string): void {
    hideTooltip();
    if (at instanceof Event) at.preventDefault();
    let x = 'clientX' in at ? at.clientX : at.x;
    let y = 'clientY' in at ? at.clientY : at.y;
    const trigger = menuTrigger(at);
    // A menu opened at the pointer would cover its own button, so a second press could not reach it.
    if (trigger && at instanceof Event) {
      const r = trigger.getBoundingClientRect();
      x = r.left;
      y = r.bottom + 4;
    }
    // A second activation of the trigger that opened this menu closes it (a keyboard press can reach here while the menu is still open).
    if (trigger && this.menuState()?.trigger === trigger) {
      this.setMenuState(null);
      return;
    }
    // Close first so a second right-click re-creates the menu at the new position.
    this.setMenuState(null);
    queueMicrotask(() => this.setMenuState({ items, x, y, title, trigger }));
  }

  closeMenu(): void {
    this.setMenuState(null);
  }

  modal(opts: { title?: string; class?: string; content: (close: () => void) => JSX.Element }): ModalHandle {
    hideTooltip();
    this.closeMenu();
    const id = nextId++;
    const close = () => {
      const entry = this.modals().find((m) => m.id === id);
      if (!entry) return;
      this.setModals((m) => m.filter((x) => x.id !== id));
      if (entry.restore?.isConnected) entry.restore.focus({ preventScroll: true });
    };
    this.setModals((m) => [...m, { id, title: opts.title, class: opts.class, content: opts.content, close, restore: document.activeElement as HTMLElement | null }]);
    return { close };
  }

  hasModal(): boolean {
    return this.modals().length > 0;
  }

  confirm(opts: { title: string; message?: string; confirmLabel?: string; danger?: boolean; cancelFocused?: boolean }): Promise<boolean> {
    return new Promise((resolve) => {
      let done = false;
      const finish = (v: boolean, close: () => void) => {
        if (done) return;
        done = true;
        close();
        resolve(v);
      };
      this.modal({
        title: opts.title,
        class: 'modal-dialog',
        content: (close) => {
          onCleanup(() => finish(false, () => {}));
          return (
            <form
              class="dialog-body"
              onSubmit={(e) => {
                e.preventDefault();
                finish(true, close);
              }}
            >
              <Show when={opts.message}>
                <p class="dialog-message">{opts.message}</p>
              </Show>
              <div class="dialog-actions">
                <Button onClick={() => finish(false, close)} ref={(el) => opts.cancelFocused && queueMicrotask(() => el.focus())}>Cancel</Button>
                <Button type="submit" variant={opts.danger ? 'danger' : 'primary'} ref={(el) => opts.cancelFocused || queueMicrotask(() => el.focus())}>
                  {opts.confirmLabel ?? 'Confirm'}
                </Button>
              </div>
            </form>
          );
        },
      });
    });
  }

  prompt(opts: { title: string; value?: string; placeholder?: string; confirmLabel?: string }): Promise<string | null> {
    return new Promise((resolve) => {
      let done = false;
      let input!: HTMLInputElement;
      const finish = (v: string | null, close: () => void) => {
        if (done) return;
        done = true;
        close();
        resolve(v);
      };
      this.modal({
        title: opts.title,
        class: 'modal-dialog',
        content: (close) => {
          onCleanup(() => finish(null, () => {}));
          return (
            <form
              class="dialog-body"
              onSubmit={(e) => {
                e.preventDefault();
                finish(input.value, close);
              }}
            >
              <input
                ref={(el) => {
                  input = el;
                  queueMicrotask(() => {
                    el.focus();
                    // Select the name without its extension, as file renames expect.
                    const dot = el.value.lastIndexOf('.');
                    el.setSelectionRange(0, dot > 0 ? dot : el.value.length);
                  });
                }}
                class="text-input dialog-input"
                value={opts.value ?? ''}
                placeholder={opts.placeholder}
                spellcheck={false}
                aria-label={opts.title}
              />
              <div class="dialog-actions">
                <Button onClick={() => finish(null, close)}>Cancel</Button>
                <Button type="submit" variant="primary">{opts.confirmLabel ?? 'Save'}</Button>
              </div>
            </form>
          );
        },
      });
    });
  }

  suggest<T>(opts: SuggestOptions<T>): ModalHandle {
    return this.modal({ class: 'modal-suggest', content: (close) => <SuggestView opts={opts as SuggestOptions<unknown>} close={close} /> });
  }

  openSettings(tabId?: string): void {
    if (this.settingsOpener) this.settingsOpener(tabId);
    else this.notice('Open a vault to change settings.');
  }
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';

function ModalFrame(props: { entry: ModalEntry; top: boolean; mobile: boolean }) {
  let el!: HTMLDivElement;
  onMount(() => {
    if (!el.contains(document.activeElement)) {
      queueMicrotask(() => {
        if (el.contains(document.activeElement)) return;
        // Dialogs focus their own field; anything else gets focus on the frame so Escape and
        // Tab work without a focus ring on an arbitrary first control.
        el.querySelector<HTMLElement>('[autofocus]')?.focus({ preventScroll: true }) ?? el.focus({ preventScroll: true });
      });
    }
  });
  const onKey = (e: KeyboardEvent) => {
    if (!props.top) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      props.entry.close();
    } else if (e.key === 'Tab') {
      const nodes = [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((n) => n.offsetParent !== null);
      if (!nodes.length) return e.preventDefault();
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };
  return (
    <div class="modal-layer" classList={{ 'is-top': props.top }} onKeyDown={onKey}>
      <div class="modal-backdrop" onClick={() => props.entry.close()} />
      <div
        ref={el}
        class={`modal ${props.entry.class ?? ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={props.entry.title}
        tabIndex={-1}
      >
        <Show when={props.entry.title}>
          <div class="modal-header">
            <h2 class="modal-title">{props.entry.title}</h2>
            <button type="button" class="icon-btn modal-close" aria-label="Close" onClick={() => props.entry.close()}>
              <Icon name="x" size={16} />
            </button>
          </div>
        </Show>
        {props.entry.content(props.entry.close)}
      </div>
    </div>
  );
}

/** Renders notices, menus and the modal stack for a `UiImpl`. */
export function UiLayer(props: { ui: UiImpl }) {
  const ui = props.ui;
  return (
    <Portal>
      <For each={ui.modals()}>{(m, i) => <ModalFrame entry={m} top={i() === ui.modals().length - 1} mobile={ui.isMobile()} />}</For>
      <Show when={ui.menuState()} keyed>
        {(m) => <Suspense>
          {ui.isMobile() ? (
            <SheetMenu items={m.items} title={m.title} onClose={() => ui.closeMenu()} />
          ) : (
            <ContextMenu items={m.items} x={m.x} y={m.y} trigger={m.trigger} onClose={() => ui.closeMenu()} />
          )}
        </Suspense>}
      </Show>
      <div class="notice-stack" aria-live="polite">
        <For each={ui.notices()}>
          {(n) => (
            <div class="notice" classList={{ 'is-error': n.kind === 'error', 'is-leaving': n.leaving }} onClick={() => ui.dismissNotice(n.id)} role={n.kind === 'error' ? 'alert' : 'status'}>
              <Show when={n.kind === 'error'}>
                <Icon name="info" size={16} class="notice-icon" />
              </Show>
              <span class="notice-text">{n.message}</span>
              <button type="button" class="icon-btn notice-close" aria-label="Dismiss" onClick={(e) => (e.stopPropagation(), ui.dismissNotice(n.id))}>
                <Icon name="x" size={14} />
              </button>
            </div>
          )}
        </For>
      </div>
      <TooltipLayer />
    </Portal>
  );
}
