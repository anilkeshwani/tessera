import { createSignal, For, onCleanup, onMount, Show, type JSX } from 'solid-js';
import type { MenuItem } from '../api';
import { Icon } from '../Icon';

type Item = Exclude<MenuItem, { type: 'separator' }>;
const isSep = (m: MenuItem): m is { type: 'separator' } => m.type === 'separator';

/** Drops leading, trailing and doubled separators. */
export function tidyMenu(items: MenuItem[]): MenuItem[] {
  const out: MenuItem[] = [];
  for (const m of items) {
    if (isSep(m) && (out.length === 0 || isSep(out[out.length - 1]))) continue;
    out.push(m);
  }
  while (out.length && isSep(out[out.length - 1])) out.pop();
  return out;
}

interface PanelProps {
  items: MenuItem[];
  x: number;
  y: number;
  /** Width of the parent item, for flipping a submenu to the left side. */
  parentLeft?: number;
  trigger?: HTMLElement;
  onDone: () => void;
  onBack?: () => void;
}

function MenuPanel(props: PanelProps) {
  let el!: HTMLDivElement;
  const items = () => tidyMenu(props.items);
  const [focus, setFocus] = createSignal(-1);
  const [sub, setSub] = createSignal<{ index: number; x: number; y: number; left: number } | null>(null);
  // Measured at the origin: a fixed box near the right or bottom edge shrinks or wraps to the space left, which hides its real size.
  const [pos, setPos] = createSignal({ x: 0, y: 0, ready: false });

  onMount(() => {
    // Layout size: getBoundingClientRect would include the scale of the opening animation.
    const width = el.offsetWidth;
    const height = el.offsetHeight;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const margin = parseFloat(getComputedStyle(el).getPropertyValue('--menu-viewport-margin'));
    let x = props.x;
    let y = props.y;
    if (x + width > vw - margin) x = (props.parentLeft === undefined ? vw - margin : props.parentLeft + 4) - width;
    const above = (props.trigger?.getBoundingClientRect().top ?? y) - height;
    if (y + height > vh - margin) y = !props.onBack && above >= margin ? above : vh - height - margin;
    setPos({ x: Math.max(margin, x), y: Math.max(margin, y), ready: true });
    el.focus();
    if (props.onBack) move(1);
  });

  const enabledIndexes = () => items().flatMap((m, i) => (!isSep(m) && !m.disabled ? [i] : []));
  const move = (d: number) => {
    const idx = enabledIndexes();
    if (!idx.length) return;
    const cur = idx.indexOf(focus());
    const next = idx[(cur + d + idx.length) % idx.length] ?? idx[0];
    setFocus(next);
    (el.children[next] as HTMLElement)?.focus();
  };

  const openSub = (i: number, rowEl: HTMLElement) => {
    const r = rowEl.getBoundingClientRect();
    setSub({ index: i, x: r.right - 4, y: r.top - 5, left: r.left });
  };

  const activate = (i: number, rowEl?: HTMLElement) => {
    const m = items()[i];
    if (!m || isSep(m) || m.disabled) return;
    if (m.submenu) {
      const row = rowEl ?? (el.children[i] as HTMLElement | undefined);
      if (row) openSub(i, row);
      return;
    }
    props.onDone();
    m.onClick?.();
  };

  const onKey = (e: KeyboardEvent) => {
    if (sub()) return;
    if (e.key === 'ArrowDown') move(1);
    else if (e.key === 'ArrowUp') move(-1);
    else if (e.key === 'Enter' || e.key === ' ') activate(focus());
    else if (e.key === 'ArrowRight') {
      const m = items()[focus()];
      if (m && !isSep(m) && m.submenu) activate(focus());
      else return;
    } else if (e.key === 'ArrowLeft' && props.onBack) props.onBack();
    else if (e.key === 'Escape') (props.onBack ?? props.onDone)();
    else if (e.key === 'Tab') props.onDone();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <>
      <div
        ref={el}
        class="menu"
        role="menu"
        tabIndex={-1}
        style={{ left: `${pos().x}px`, top: `${pos().y}px`, opacity: pos().ready ? 1 : 0 }}
        onKeyDown={onKey}
        onContextMenu={(e) => e.preventDefault()}
      >
        <For each={items()}>
          {(m, i) =>
            isSep(m) ? (
              <div class="menu-sep" role="separator" />
            ) : (
              <div
                class="menu-item"
                role={(m as Item).checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
                aria-checked={(m as Item).checked}
                tabIndex={-1}
                aria-disabled={(m as Item).disabled}
                aria-haspopup={(m as Item).submenu ? 'menu' : undefined}
                aria-expanded={(m as Item).submenu ? sub()?.index === i() : undefined}
                classList={{ 'is-focused': focus() === i(), 'is-disabled': (m as Item).disabled, 'is-danger': (m as Item).danger, 'has-desc': !!(m as Item).description }}
                onPointerEnter={(e) => {
                  setFocus(i());
                  if ((m as Item).submenu) openSub(i(), e.currentTarget);
                  else setSub(null);
                }}
                onClick={(e) => activate(i(), e.currentTarget)}
              >
                <span class="menu-item-icon">
                  <Show when={(m as Item).checked !== undefined} fallback={<Show when={(m as Item).icon}><Icon name={(m as Item).icon!} size={16} /></Show>}>
                    <Show when={(m as Item).checked}>
                      <Icon name="check" size={16} />
                    </Show>
                  </Show>
                </span>
                <span class="menu-item-label">
                  {(m as Item).label}
                  <Show when={(m as Item).description}>
                    <span class="menu-item-desc">{(m as Item).description}</span>
                  </Show>
                </span>
                <Show when={(m as Item).hotkey}>
                  <span class="menu-item-hotkey">{(m as Item).hotkey}</span>
                </Show>
                <Show when={(m as Item).submenu}>
                  <Icon name="chevron-right" size={14} class="menu-item-more" />
                </Show>
              </div>
            )
          }
        </For>
      </div>
      <Show when={sub()} keyed>
        {(s) => (
          <MenuPanel
            items={(items()[s.index] as Item).submenu ?? []}
            x={s.x}
            y={s.y}
            parentLeft={s.left}
            onDone={props.onDone}
            onBack={() => {
              setSub(null);
              el.focus();
            }}
          />
        )}
      </Show>
    </>
  );
}

/** Pressing a menu's own trigger closes the menu; the click that follows would reopen it, so it is dropped. */
function swallowNextClick(trigger: HTMLElement) {
  const off = () => {
    window.removeEventListener('click', swallow, true);
    clearTimeout(timer);
  };
  const swallow = (e: MouseEvent) => {
    if (!trigger.contains(e.target as Node)) return;
    e.preventDefault();
    e.stopPropagation();
    off();
  };
  const timer = setTimeout(off, 800);
  window.addEventListener('click', swallow, true);
}

/** Floating context menu with submenus, keyboard navigation and viewport clamping. */
export function ContextMenu(props: { items: MenuItem[]; x: number; y: number; trigger?: HTMLElement; onClose: () => void }) {
  let root!: HTMLDivElement;
  const prevFocus = props.trigger ?? (document.activeElement as HTMLElement | null);
  const close = () => props.onClose();
  onMount(() => {
    const trigger = props.trigger;
    trigger?.setAttribute('aria-expanded', 'true');
    const onDown = (e: PointerEvent) => {
      if (root.contains(e.target as Node)) return;
      if (trigger && e.button === 0 && trigger.contains(e.target as Node)) swallowNextClick(trigger);
      close();
    };
    const onBlur = () => close();
    // Escape closes the menu even when focus stayed on the element that opened it.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !root.contains(document.activeElement)) {
        e.preventDefault();
        e.stopPropagation();
        close();
      }
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('blur', onBlur);
    window.addEventListener('resize', onBlur);
    onCleanup(() => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('resize', onBlur);
      trigger?.setAttribute('aria-expanded', 'false');
      if (prevFocus?.isConnected && document.activeElement && root.contains(document.activeElement)) prevFocus.focus();
    });
  });
  return (
    <div ref={root} class="menu-layer">
      <MenuPanel items={props.items} x={props.x} y={props.y} trigger={props.trigger} onDone={close} />
    </div>
  );
}

/** Touch version: a bottom sheet with large rows; submenus replace the list with a back row. */
export function SheetMenu(props: { items: MenuItem[]; onClose: () => void; title?: string }) {
  const [stack, setStack] = createSignal<{ items: MenuItem[]; title?: string }[]>([{ items: props.items, title: props.title }]);
  const top = () => stack()[stack().length - 1];
  // Like ContextMenu, return keyboard and screen reader users to the control that opened the menu.
  const prevFocus = document.activeElement as HTMLElement | null;
  onCleanup(() => {
    const active = document.activeElement;
    if (prevFocus?.isConnected && (!active || active === document.body || active.closest('.sheet-layer'))) prevFocus.focus({ preventScroll: true });
  });
  return (
    <Sheet onClose={props.onClose} title={top().title}>
      <Show when={stack().length > 1}>
        <button class="sheet-row sheet-back" onClick={() => setStack((s) => s.slice(0, -1))}>
          <Icon name="chevron-left" size={18} />
          <span>Back</span>
        </button>
      </Show>
      <For each={tidyMenu(top().items)}>
        {(m) =>
          isSep(m) ? (
            <div class="sheet-sep" />
          ) : (
            <button
              class="sheet-row"
              aria-pressed={(m as Item).checked}
              classList={{ 'is-danger': (m as Item).danger }}
              disabled={(m as Item).disabled}
              onClick={() => {
                const it = m as Item;
                if (it.submenu) return setStack((s) => [...s, { items: it.submenu!, title: it.label }]);
                props.onClose();
                it.onClick?.();
              }}
            >
              <span class="sheet-row-icon">
                <Show when={(m as Item).checked} fallback={<Show when={(m as Item).icon}><Icon name={(m as Item).icon!} size={18} /></Show>}>
                  <Icon name="check" size={18} />
                </Show>
              </span>
              <span class="sheet-row-label">
                {(m as Item).label}
                <Show when={(m as Item).description}>
                  <span class="menu-item-desc">{(m as Item).description}</span>
                </Show>
              </span>
              <Show when={(m as Item).submenu}>
                <Icon name="chevron-right" size={16} class="sheet-row-more" />
              </Show>
            </button>
          )
        }
      </For>
    </Sheet>
  );
}

/**
 * Bottom sheet that slides up from the screen edge. Drag the handle down to dismiss.
 * Used for menus and pickers on phones.
 */
export function Sheet(props: { onClose: () => void; title?: string; children: JSX.Element; class?: string }) {
  let panel!: HTMLDivElement;
  let startY = 0;
  let dy = 0;
  let dragging = false;
  const [closing, setClosing] = createSignal(false);
  const close = () => {
    if (closing()) return;
    setClosing(true);
    panel.style.transform = '';
    setTimeout(props.onClose, 180);
  };
  const onStart = (e: TouchEvent) => {
    if (panel.scrollTop > 0) return;
    dragging = true;
    startY = e.touches[0].clientY;
    dy = 0;
    panel.style.transition = 'none';
  };
  const onMove = (e: TouchEvent) => {
    if (!dragging) return;
    dy = Math.max(0, e.touches[0].clientY - startY);
    panel.style.transform = `translate3d(0, ${dy}px, 0)`;
  };
  const onEnd = () => {
    if (!dragging) return;
    dragging = false;
    panel.style.transition = '';
    if (dy > 80) close();
    else panel.style.transform = '';
  };
  onMount(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    window.addEventListener('keydown', onKey, true);
    onCleanup(() => window.removeEventListener('keydown', onKey, true));
  });
  return (
    <div class="sheet-layer" classList={{ 'is-closing': closing() }}>
      <div class="sheet-backdrop" onClick={close} />
      <div ref={panel} class={`sheet ${props.class ?? ''}`} role="dialog" onTouchStart={onStart} onTouchMove={onMove} onTouchEnd={onEnd}>
        <div class="sheet-handle" />
        <Show when={props.title}>
          <div class="sheet-title">{props.title}</div>
        </Show>
        {props.children}
      </div>
    </div>
  );
}
