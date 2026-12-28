import { StateField } from '@codemirror/state';
import { EditorView, showTooltip, type Tooltip, type TooltipView } from '@codemirror/view';
import { render } from 'solid-js/web';
import { Icon } from '@/ui/Icon';
import { hideTooltip, hideTooltipWithin, showTooltip as showAppTooltip } from '@/ui/primitives/Tooltip';
import { ctxOf } from '../live/context';
import { insertCallout, setHeading, toggleBlockquote, toggleList } from '../cm/formatting';
import { markActive } from './caret';
import { visualWrap } from './marks';
import { editLink, popup } from './popover';
import { toolbarTop } from './toolbarPosition';

const toolbar = (view: EditorView): TooltipView => {
  const dom = document.createElement('div');
  dom.className = 've-toolbar';
  dom.setAttribute('role', 'toolbar');
  dom.setAttribute('aria-label', 'Text formatting');
  const disposers: (() => void)[] = [];
  const app = ctxOf(view.state).app;
  const add = (label: string, icon: string, run: (button: HTMLButtonElement) => void, id?: string, pressed?: boolean) => {
    const button = dom.appendChild(document.createElement('button'));
    button.type = 'button';
    button.className = 'icon-btn ve-tool';
    button.setAttribute('aria-label', label);
    const tip = (event?: PointerEvent) => {
      const key = id && app?.commands.keyLabel(`editor:${id}`);
      showAppTooltip(button, key ? `${label} (${key})` : label, event);
    };
    button.addEventListener('pointerenter', tip);
    button.addEventListener('pointerleave', hideTooltip);
    button.addEventListener('pointerdown', hideTooltip);
    button.addEventListener('focus', () => tip());
    button.addEventListener('blur', hideTooltip);
    if (pressed !== undefined) button.setAttribute('aria-pressed', String(pressed));
    disposers.push(render(() => <Icon name={icon} />, button));
    button.addEventListener('mousedown', (e) => e.preventDefault());
    button.addEventListener('click', () => run(button));
  };
  const command = (run: (v: EditorView) => unknown) => { run(view); view.focus(); };
  const active = (open: string) => markActive(view.state, open) || (open === '_' || open === '*') && markActive(view.state, open === '_' ? '*' : '_');
  for (const [label, icon, open, id] of [
    ['Bold', 'bold', '**', 'toggle-bold'], ['Italic', 'italic', app?.settings.store.editor.italicMarker ?? '_', 'toggle-italic'], ['Strikethrough', 'strikethrough', '~~', 'toggle-strikethrough'], ['Highlight', 'highlighter', '==', 'toggle-highlight'], ['Code', 'code', '`', 'toggle-code'],
  ]) add(label, icon, () => command(visualWrap(id === 'toggle-italic' ? app?.settings.store.editor.italicMarker ?? '_' : open)), id, active(open));
  add('Link', 'link', () => editLink(view), 'insert-link');
  add('Block type', 'heading', (button) => {
    const rect = button.getBoundingClientRect();
    app?.ui.menu([0, 1, 2, 3, 4, 5, 6].map((level) => ({ label: level ? `Heading ${level}` : 'Paragraph', hotkey: app.commands.keyLabel(`editor:${level ? `set-heading-${level}` : 'set-paragraph'}`), onClick: () => command(setHeading(level)) })), { x: rect.left, y: rect.bottom });
  });
  add('Bullet list', 'list', () => command(toggleList('bullet')), 'toggle-bullet-list');
  add('Numbered list', 'list-ordered', () => command(toggleList('ordered')), 'toggle-numbered-list');
  add('Task list', 'list-checks', () => command(toggleList('task')), 'toggle-checklist');
  add('Quote', 'quote', () => command(toggleBlockquote), 'toggle-blockquote');
  add('Callout', 'message-square-quote', () => command(insertCallout()), 'insert-callout');
  dom.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); view.focus(); }
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      const buttons = [...dom.querySelectorAll('button')];
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      buttons[(index + (event.key === 'ArrowLeft' ? -1 : 1) + buttons.length) % buttons.length].focus();
      event.preventDefault();
    }
  });
  let geometry: { top: number; bottom: number; height: number; gap: number; ceiling: number; floor: number; previous: number };
  return {
    dom,
    getCoords() {
      const r = view.state.selection.main;
      const start = view.coordsAtPos(r.from) ?? { left: 0, right: 0, top: 0, bottom: 0 };
      const end = view.coordsAtPos(r.to, -1) ?? start;
      const node = view.domAtPos(r.from).node;
      const line = (node instanceof Element ? node : node.parentElement)?.closest('.cm-line') ?? view.contentDOM.children[view.domAtPos(r.from).offset];
      let previous = line?.previousElementSibling;
      while (previous && !previous.textContent?.trim()) previous = previous.previousElementSibling;
      const bounds = view.scrollDOM.getBoundingClientRect();
      geometry = { top: start.top, bottom: end.bottom, height: dom.getBoundingClientRect().height, gap: parseFloat(getComputedStyle(dom).getPropertyValue('--ve-toolbar-gap')), ceiling: bounds.top, floor: bounds.bottom, previous: previous?.getBoundingClientRect().bottom ?? -Infinity };
      return { left: start.left, right: start.right, top: start.top, bottom: end.bottom };
    },
    positioned(space) {
      const g = geometry;
      const top = toolbarTop(g.top, g.bottom, g.height, g.gap, Math.max(space.top, g.ceiling), Math.min(space.bottom, g.floor), g.previous);
      const placed = dom.classList.contains('cm-tooltip-above') ? g.top - g.height : g.bottom;
      dom.style.top = `${parseFloat(dom.style.top) + (top - placed) / view.scaleY}px`;
    },
    destroy() { hideTooltipWithin(dom); disposers.forEach((dispose) => dispose()); },
  };
};

export const selectionToolbar = StateField.define<Tooltip | null>({
  create: () => null,
  update(value, tr) {
    if (!tr.selection && !tr.docChanged && !tr.effects.length) return value;
    const r = tr.state.selection.main;
    if (r.empty || tr.state.field(popup)) return null;
    return { pos: r.from, end: r.to, above: true, strictSide: false, create: toolbar };
  },
  provide: (field) => showTooltip.from(field),
});

export function focusToolbar(view: EditorView): boolean {
  const toolbar = view.dom.querySelector<HTMLElement>('.ve-toolbar button');
  if (!toolbar) return false;
  toolbar.focus();
  return true;
}
