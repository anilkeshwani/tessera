import { StateField } from '@codemirror/state';
import { EditorView, showTooltip, type Tooltip } from '@codemirror/view';
import { render } from 'solid-js/web';
import { Icon } from '@/ui/Icon';
import { ctxOf } from '../live/context';
import { insertCallout, setHeading, toggleBlockquote, toggleList } from '../cm/formatting';
import { markActive } from './caret';
import { visualWrap } from './marks';
import { editLink, popup } from './popover';

const toolbar = (view: EditorView) => {
  const dom = document.createElement('div');
  dom.className = 've-toolbar';
  dom.setAttribute('role', 'toolbar');
  dom.setAttribute('aria-label', 'Text formatting');
  const disposers: (() => void)[] = [];
  const add = (label: string, icon: string, run: (button: HTMLButtonElement) => void, pressed?: boolean) => {
    const button = dom.appendChild(document.createElement('button'));
    button.type = 'button';
    button.className = 'icon-btn ve-tool';
    button.setAttribute('aria-label', label);
    button.title = label;
    if (pressed !== undefined) button.setAttribute('aria-pressed', String(pressed));
    disposers.push(render(() => <Icon name={icon} />, button));
    button.addEventListener('mousedown', (e) => e.preventDefault());
    button.addEventListener('click', () => run(button));
  };
  const command = (run: (v: EditorView) => unknown) => { run(view); view.focus(); };
  for (const [label, icon, open] of [
    ['Bold', 'bold', '**'], ['Italic', 'italic', '*'], ['Strikethrough', 'strikethrough', '~~'], ['Highlight', 'highlighter', '=='], ['Code', 'code', '`'],
  ]) add(label, icon, () => command(visualWrap(open)), markActive(view.state, open));
  add('Link', 'link', () => editLink(view));
  add('Block type', 'heading', (button) => {
    const rect = button.getBoundingClientRect();
    ctxOf(view.state).app?.ui.menu([0, 1, 2, 3, 4, 5, 6].map((level) => ({ label: level ? `Heading ${level}` : 'Paragraph', onClick: () => command(setHeading(level)) })), { x: rect.left, y: rect.bottom });
  });
  add('Bullet list', 'list', () => command(toggleList('bullet')));
  add('Numbered list', 'list-ordered', () => command(toggleList('ordered')));
  add('Task list', 'list-checks', () => command(toggleList('task')));
  add('Quote', 'quote', () => command(toggleBlockquote));
  add('Callout', 'message-square-quote', () => command(insertCallout()));
  dom.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); view.focus(); }
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      const buttons = [...dom.querySelectorAll('button')];
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      buttons[(index + (event.key === 'ArrowLeft' ? -1 : 1) + buttons.length) % buttons.length].focus();
      event.preventDefault();
    }
  });
  return { dom, destroy() { disposers.forEach((dispose) => dispose()); } };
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
