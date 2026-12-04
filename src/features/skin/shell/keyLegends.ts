import type { App } from '@/core/app';

/** How long the Command key must be held alone before the legends show. */
export const HOLD_MS = 500;

/** Panes whose reveal command does not follow the `<pane>:open` or `<pane>:show` pattern. */
const PANE_COMMANDS: Record<string, string> = { search: 'global-search:open', tags: 'tags-view:open', 'file-explorer': 'file-explorer:open' };
/** Ribbon actions whose command id differs from the action id. */
const RIBBON_COMMANDS: Record<string, string> = { 'new-note': 'app:new-note', 'daily-notes:open': 'daily-notes:open-today', switcher: 'switcher:open' };

/**
 * Controls the shell renders, mapped to the commands they run. Elements may also name their
 * command directly with `data-command`. Each entry returns candidate ids; the first one with a
 * binding wins.
 */
const TARGETS: [selector: string, commands: (el: HTMLElement) => string[]][] = [
  ['[data-command]', (el) => [el.dataset.command!]],
  ['.ws-tab-new', () => ['workspace:new-tab']],
  ['.ws-left-toggle, .ws-sidebar.is-left .ws-sidebar-collapse, .ws-ribbon-top .icon-btn', () => ['app:toggle-left-sidebar']],
  ['.ws-right-toggle, .ws-sidebar.is-right .ws-sidebar-collapse', () => ['app:toggle-right-sidebar']],
  ['[data-testid="open-settings"]', () => ['app:open-settings']],
  ['.ws-ribbon-bottom .icon-btn:not([data-testid])', () => ['app:switch-vault']],
  ['[data-ribbon]', (el) => {
    const id = el.dataset.ribbon!;
    return [RIBBON_COMMANDS[id] ?? '', id, `${id}:open`].filter(Boolean);
  }],
  ['.ws-pane-tabs [data-pane]', (el) => {
    const id = el.dataset.pane!;
    return [PANE_COMMANDS[id] ?? '', `${id}:open`, `${id}:show`].filter(Boolean);
  }],
  ['.ws-group.is-active .ws-tab', (el) => {
    const tabs = [...(el.parentElement?.children ?? [])].filter((c) => c.classList.contains('ws-tab'));
    const i = tabs.indexOf(el);
    if (i === tabs.length - 1 && i >= 8) return ['workspace:goto-last-tab'];
    return i >= 0 && i < 8 ? [`workspace:goto-tab-${i + 1}`] : [];
  }],
];

export interface Legend {
  label: string;
  rect: DOMRect;
}

/** Every visible control with a bound command, measured in one pass before anything is drawn. */
export function collectLegends(root: ParentNode, keyLabel: (id: string) => string | undefined): Legend[] {
  const out: Legend[] = [];
  const seen = new Set<Element>();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  for (const [selector, commands] of TARGETS) {
    for (const el of root.querySelectorAll<HTMLElement>(selector)) {
      if (seen.has(el)) continue;
      seen.add(el);
      if (el.closest('[aria-hidden="true"], .is-collapsed')) continue;
      let label: string | undefined;
      for (const id of commands(el)) if ((label = keyLabel(id))) break;
      if (!label) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0 || rect.right < 0 || rect.bottom < 0 || rect.left > vw || rect.top > vh) continue;
      out.push({ label, rect });
    }
  }
  return out;
}

/** The modifier prefix of the go-to-tab keys ("⌃" from "⌃1"), shown before each tab's number. */
export function tabKeyPrefix(label: string | undefined): string {
  return label && label.endsWith('1') ? label.slice(0, -1) : '';
}

/**
 * `keyLegends: on`. Holding Command (Control off Apple platforms) alone for half a second lays one
 * overlay over the window with a keycap on each control that has a shortcut. Releasing the key,
 * pressing any other key, clicking or leaving the window removes it at once.
 */
export function installKeyLegends(app: App): () => void {
  const holdKey = app.platform.isApple ? 'Meta' : 'Control';
  let timer: ReturnType<typeof setTimeout> | undefined;
  let layer: HTMLElement | null = null;

  const hide = () => {
    clearTimeout(timer);
    timer = undefined;
    layer?.remove();
    layer = null;
  };

  const show = () => {
    timer = undefined;
    const legends = collectLegends(document, (id) => app.commands.keyLabel(id));
    layer = document.createElement('div');
    layer.className = 'skin-legends';
    layer.setAttribute('aria-hidden', 'true');
    for (const { label, rect } of legends) {
      const cap = document.createElement('span');
      cap.className = 'skin-legend';
      cap.textContent = label;
      // Small controls are covered whole, like a keypad overlay; wide ones get a centered cap.
      const inset = 2;
      cap.style.left = `${rect.left + rect.width / 2}px`;
      cap.style.top = `${rect.top + rect.height / 2}px`;
      cap.style.minWidth = `${Math.min(rect.width, 48) - 2 * inset}px`;
      cap.style.height = `${Math.min(rect.height, 28) - 2 * inset}px`;
      cap.style.translate = '-50% -50%';
      layer.append(cap);
    }
    document.body.append(layer);
  };

  const onDown = (e: KeyboardEvent) => {
    if (e.key === holdKey && !e.repeat && !e.shiftKey && !e.altKey && !(holdKey === 'Meta' ? e.ctrlKey : e.metaKey)) {
      hide();
      timer = setTimeout(show, HOLD_MS);
    } else if (e.key !== holdKey) hide();
  };
  const onUp = (e: KeyboardEvent) => e.key === holdKey && hide();

  const setPrefix = () => {
    const p = tabKeyPrefix(app.commands.keyLabel('workspace:goto-tab-1'));
    document.documentElement.style.setProperty('--tab-key-prefix', JSON.stringify(p));
  };
  setPrefix();
  const offKeymap = app.commands.on('keymap', setPrefix);

  window.addEventListener('keydown', onDown, true);
  window.addEventListener('keyup', onUp, true);
  window.addEventListener('pointerdown', hide, true);
  window.addEventListener('blur', hide);
  document.addEventListener('visibilitychange', hide);
  return () => {
    hide();
    offKeymap();
    document.documentElement.style.removeProperty('--tab-key-prefix');
    window.removeEventListener('keydown', onDown, true);
    window.removeEventListener('keyup', onUp, true);
    window.removeEventListener('pointerdown', hide, true);
    window.removeEventListener('blur', hide);
    document.removeEventListener('visibilitychange', hide);
  };
}
