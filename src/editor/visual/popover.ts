import { EditorSelection, EditorState, StateEffect, StateField } from '@codemirror/state';
import { EditorView, showTooltip, type Tooltip, type TooltipView } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import { CompletionContext } from '@codemirror/autocomplete';
import { linkSource } from '../complete/sources';
import { ctxOf, liveContext } from '../live/context';
import { openLinkFromEvent } from '../live';
import { minimalChange } from '../doc/registry';
import { spansAt } from './marks';
import { parseWikilinkInner, wikilinkDisplay } from '../syntax/patterns';

interface Popup { kind: 'link' | 'block'; from: number; to: number; label?: string; focus?: boolean }
interface PopupSession extends Popup { create: Tooltip['create'] }
export const setPopup = StateEffect.define<Popup | null>();
export const popup = StateField.define<PopupSession | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(setPopup)) {
      if (!effect.value) return null;
      const initial = effect.value;
      const original = tr.newDoc.sliceString(initial.from, initial.to);
      return { ...initial, create: (view) => createPopup(view, initial, original) };
    }
    if (value && (tr.isUserEvent('input') || tr.isUserEvent('delete') || tr.selection && (tr.newSelection.main.head < value.from || tr.newSelection.main.head > value.to))) return null;
    if (tr.docChanged && value) {
      const from = tr.changes.mapPos(value.from, 1);
      return { ...value, from, to: Math.max(from, tr.changes.mapPos(value.to, -1)) };
    }
    return value;
  },
  provide: (field) => showTooltip.from(field, (value): Tooltip | null => value ? {
    pos: value.from, end: value.to, above: false, strictSide: false, create: value.create,
  } : null),
});

export function editLink(view: EditorView, pos = view.state.selection.main.head, focus = true): boolean {
  const r = view.state.selection.main;
  const span = spansAt(view.state, pos).find((s) => s.name === 'Link' || s.name === 'WikiLink');
  view.dispatch({ effects: setPopup.of({ kind: 'link', from: span?.from ?? r.from, to: span?.to ?? r.to, focus }) });
  return true;
}

export function referenceTarget(state: EditorState, label: string): string {
  const normalize = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase();
  const key = normalize(label);
  for (let node = syntaxTree(state).topNode.firstChild; node; node = node.nextSibling) {
    if (node.name !== 'LinkReference') continue;
    const name = node.getChild('LinkLabel');
    const url = node.getChild('URL');
    if (name && url && normalize(state.sliceDoc(name.from + 1, name.to - 1)) === key) return state.sliceDoc(url.from, url.to).replace(/^<|>$/g, '');
  }
  return '';
}

export function editBlock(view: EditorView, pos = view.state.selection.main.head, source = false): boolean {
  let node = syntaxTree(view.state).resolveInner(pos, 1);
  if (node.name === 'Document') node = node.childAfter(pos) ?? node;
  while (node.parent && node.parent.name !== 'Document' && node.name !== 'InlineMath') node = node.parent;
  const line = view.state.doc.lineAt(pos);
  const from = source ? line.from : node.from;
  const to = source ? line.to : node.to;
  const label = !source && node.name === 'FencedCode' ? 'Edit code' : !source && (node.name === 'BlockMath' || node.name === 'InlineMath') ? 'Edit math' : 'Edit as Markdown';
  view.dispatch({ effects: setPopup.of({ kind: 'block', from, to, label }) });
  return true;
}

function button(label: string, action: () => void): HTMLButtonElement {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = 'btn';
  el.textContent = label;
  el.addEventListener('click', action);
  return el;
}

function createPopup(view: EditorView, initial: Popup, original: string): TooltipView {
  const dom = document.createElement('form');
  dom.className = 've-popover';
  dom.setAttribute('role', 'dialog');
  dom.setAttribute('aria-label', initial.kind === 'link' ? 'Edit link' : initial.label!);
  const title = dom.appendChild(document.createElement('div'));
  title.className = 've-popover-title';
  title.textContent = dom.getAttribute('aria-label');
  let alive = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let queryId = 0;
  const close = () => { view.dispatch({ effects: setPopup.of(null) }); view.focus(); };
  const current = () => view.state.field(popup) ?? initial;
  let firstInput: HTMLElement;
  let save: () => void;
  const commit = (text: string, caret?: number) => {
    const range = current();
    const before = view.state.sliceDoc(range.from, range.to);
    if (before !== original) {
      ctxOf(view.state).app?.ui.notice('This block changed while the editor was open. Reopen it to keep those changes.');
      return;
    }
    const change = minimalChange(before, text);
    view.dispatch({
      changes: change ? { from: range.from + change.from, to: range.from + change.to, insert: change.insert } : undefined,
      selection: caret === undefined ? undefined : EditorSelection.cursor(range.from + caret),
      effects: setPopup.of(null), userEvent: 'input.visual',
    });
    view.focus();
  };
  const field = (label: string, value: string) => {
    const wrap = dom.appendChild(document.createElement('label'));
    wrap.className = 've-field';
    wrap.append(label);
    const input = wrap.appendChild(document.createElement('input'));
    input.className = 'text-input';
    input.value = value;
    input.setAttribute('aria-label', label);
    return input;
  };
  const actions = document.createElement('div');
  actions.className = 've-actions';
  if (initial.kind === 'link') {
    const span = spansAt(view.state, initial.from, initial.to).find((s) => s.from === initial.from && (s.name === 'Link' || s.name === 'WikiLink'));
    const wiki = span?.name === 'WikiLink';
    const wikiTarget = wiki ? original.slice(2, -2).split('|')[0] : '';
    const mdTarget = span && !wiki ? /^\]\(\s*(?:<([^>]*)>|([^\s]*?))(?:\s+[^)]*)?\)$/.exec(span.close) : null;
    const parsedWiki = wiki ? parseWikilinkInner(original.slice(2, -2)) : null;
    const display = parsedWiki ? wikilinkDisplay(parsedWiki) : span ? view.state.sliceDoc(span.start, span.end) : original;
    const reference = span && !wiki && !mdTarget ? referenceTarget(view.state, /^\]\[([^\]]*)\]$/.exec(span.close)?.[1] || display) : '';
    const destination = wiki ? wikiTarget : mdTarget?.[1] ?? mdTarget?.[2] ?? reference;
    const alias = parsedWiki?.alias ?? '';
    const text = field('Text', wiki ? alias : display);
    text.placeholder = display;
    const target = field('Target', destination);
    target.spellcheck = false;
    const suggestions = dom.appendChild(document.createElement('div'));
    suggestions.className = 've-suggestions';
    suggestions.setAttribute('aria-label', 'Notes');
    const app = ctxOf(view.state).app;
    const source = app ? linkSource(app) : null;
    target.addEventListener('input', () => {
      clearTimeout(timer);
      const id = ++queryId;
      timer = setTimeout(async () => {
        if (!source || !target.value || /^[a-z]+:/i.test(target.value)) { suggestions.replaceChildren(); return; }
        let options: readonly { label: string; target: string }[];
        try {
          if (target.value.includes('#')) {
            const query = '[[' + target.value;
            const state = EditorState.create({ doc: query, extensions: [liveContext.of(ctxOf(view.state))] });
            const result = await source(new CompletionContext(state, query.length, true));
            options = result?.options.map((option) => ({
              label: option.label,
              target: query.slice(2, result.from) + option.label + query.slice(result.to ?? query.length),
            })) ?? [];
          } else {
            const query = target.value.replace(/["\\]/g, '\\$&');
            options = (await app!.search.search(`file:"${query}"`, { limit: 6, maxMatchesPerFile: 0 })).map((row) => ({ label: row.path.replace(/\.md$/i, ''), target: row.path.replace(/\.md$/i, '') }));
          }
        } catch {
          if (alive && id === queryId) suggestions.replaceChildren();
          return;
        }
        if (!alive || id !== queryId) return;
        suggestions.replaceChildren();
        for (const option of options.slice(0, 6)) {
          const choice = button(option.label, () => { target.value = option.target; suggestions.replaceChildren(); target.focus(); });
          choice.className = 'btn btn-ghost ve-suggestion';
          suggestions.append(choice);
        }
      }, 120);
    });
    save = () => {
      if (!target.value.trim()) { commit(text.value || display); return; }
      const dest = target.value.trim();
      const escapeText = (s: string) => s.replace(/[\\[\]]/g, '\\$&');
      const value = wiki
        ? `[[${dest.replace(/[\]\r\n|]/g, '')}${text.value ? '|' + text.value.replace(/[\]\r\n|]/g, '') : ''}]]`
        : `[${escapeText(text.value || dest)}](${dest.replace(/[\s()<>]/g, (c) => encodeURIComponent(c).replace(/\(/g, '%28').replace(/\)/g, '%29'))})`;
      if (span && text.value === (wiki ? alias : display) && dest === destination) close();
      else commit(value, wiki ? value.length - 2 : 1 + escapeText(text.value || dest).length);
    };
    actions.append(button('Open', () => { if (app && target.value) openLinkFromEvent(app, target.value, ctxOf(view.state).path(), null); }), button('Remove', () => commit(text.value || display)));
    firstInput = target;
  } else {
    let from = 0;
    let to = original.length;
    let separator = '';
    if (initial.label === 'Edit math') {
      const fence = original.startsWith('$$') ? 2 : 1;
      from = fence;
      to = original.length - fence;
      if (original[from] === '\n') from++;
      if (original[to - 1] === '\n') to--;
      to = Math.max(from, to);
    } else if (initial.label === 'Edit code') {
      const first = original.indexOf('\n');
      const last = original.lastIndexOf('\n');
      const closed = first >= 0 && /^\s*(?:`{3,}|~{3,})\s*$/.test(original.slice(last + 1));
      from = first >= 0 ? first + 1 : original.length;
      to = closed ? Math.max(from, last) : original.length;
      if (closed && first === last) separator = '\n';
    }
    const input = dom.appendChild(document.createElement('textarea'));
    input.className = 've-source text-input';
    input.setAttribute('aria-label', initial.label!);
    input.spellcheck = false;
    input.value = original.slice(from, to);
    save = () => {
      if (input.value === original.slice(from, to)) { close(); return; }
      const prefix = original.slice(0, from) + (initial.label === 'Edit code' && !original.includes('\n') ? '\n' : '');
      commit(prefix + input.value + separator + original.slice(to));
    };
    firstInput = input;
  }
  actions.append(button('Cancel', close), button('Apply', () => save()));
  dom.append(actions);
  dom.addEventListener('submit', (e) => { e.preventDefault(); save(); });
  dom.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); save(); }
    if (e.key === 'Tab') {
      const items = [...dom.querySelectorAll<HTMLElement>('input, textarea, button')];
      const edge = e.shiftKey ? items[0] : items[items.length - 1];
      if (document.activeElement === edge) { e.preventDefault(); (e.shiftKey ? items[items.length - 1] : items[0]).focus(); }
    }
  });
  const outside = (event: PointerEvent) => {
    if (!dom.contains(event.target as Node)) view.dispatch({ effects: setPopup.of(null) });
  };
  return {
    dom,
    mount() { if (initial.focus !== false) firstInput.focus(); document.addEventListener('pointerdown', outside); },
    destroy() { alive = false; clearTimeout(timer); document.removeEventListener('pointerdown', outside); },
  };
}
