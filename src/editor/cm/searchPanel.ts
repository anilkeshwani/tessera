import type { EditorView, Panel, ViewUpdate } from '@codemirror/view';
import {
  SearchQuery, closeSearchPanel, findNext, findPrevious, getSearchQuery, replaceAll, replaceNext, setSearchQuery,
} from '@codemirror/search';
import { lucideIcon } from '../render/icons';

/** Whether the next panel open should show the replace row. Set by the replace command. */
const wantReplace = new WeakSet<EditorView>();

export function requestReplace(view: EditorView): void {
  wantReplace.add(view);
  view.dom.querySelector('.sp-panel')?.classList.add('show-replace');
}

function countMatches(view: EditorView, q: SearchQuery): { index: number; total: number } {
  if (!q.valid || !q.search) return { index: 0, total: 0 };
  const cursor = q.getCursor(view.state);
  const head = view.state.selection.main.from;
  let total = 0;
  let index = 0;
  for (let r = cursor.next(); !r.done; r = cursor.next()) {
    total++;
    if (r.value.from <= head) index = total;
    if (total >= 9999) break;
  }
  return { index, total };
}

export function iconButton(icon: string, title: string, onClick: () => void, cls = ''): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = `sp-btn ${cls}`;
  b.title = title;
  b.setAttribute('aria-label', title);
  b.appendChild(lucideIcon(icon, 15));
  b.addEventListener('mousedown', (e) => e.preventDefault());
  b.addEventListener('click', onClick);
  return b;
}

export function toggle(label: string, title: string, onChange: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'sp-toggle';
  b.textContent = label;
  b.title = title;
  b.setAttribute('aria-pressed', 'false');
  b.addEventListener('mousedown', (e) => e.preventDefault());
  b.addEventListener('click', () => {
    b.setAttribute('aria-pressed', b.getAttribute('aria-pressed') === 'true' ? 'false' : 'true');
    onChange();
  });
  return b;
}

/** Find and replace panel styled to match the app. */
export function searchPanel(view: EditorView): Panel {
  const dom = document.createElement('div');
  dom.className = 'sp-panel';
  if (wantReplace.has(view)) dom.classList.add('show-replace');
  const q0 = getSearchQuery(view.state);

  const findRow = dom.appendChild(document.createElement('div'));
  findRow.className = 'sp-row';
  const expand = iconButton('chevron-right', 'Toggle replace', () => dom.classList.toggle('show-replace'), 'sp-expand');
  findRow.appendChild(expand);
  const field = findRow.appendChild(document.createElement('div'));
  field.className = 'sp-field';
  const input = field.appendChild(document.createElement('input'));
  input.className = 'sp-input';
  input.placeholder = 'Find';
  input.setAttribute('main-field', 'true');
  input.value = q0.search;
  const count = field.appendChild(document.createElement('span'));
  count.className = 'sp-count';
  const caseT = toggle('Aa', 'Match case', () => commit());
  const wordT = toggle('W', 'Whole word', () => commit());
  const regexT = toggle('.*', 'Regular expression', () => commit());
  caseT.setAttribute('aria-pressed', String(q0.caseSensitive));
  wordT.setAttribute('aria-pressed', String(q0.wholeWord));
  regexT.setAttribute('aria-pressed', String(q0.regexp));
  field.append(caseT, wordT, regexT);
  findRow.append(
    iconButton('arrow-up', 'Previous match', () => findPrevious(view)),
    iconButton('arrow-down', 'Next match', () => findNext(view)),
    iconButton('x', 'Close', () => closeSearchPanel(view)),
  );

  const replaceRow = dom.appendChild(document.createElement('div'));
  replaceRow.className = 'sp-row sp-replace-row';
  const spacer = replaceRow.appendChild(document.createElement('span'));
  spacer.className = 'sp-spacer';
  const rfield = replaceRow.appendChild(document.createElement('div'));
  rfield.className = 'sp-field';
  const rinput = rfield.appendChild(document.createElement('input'));
  rinput.className = 'sp-input';
  rinput.placeholder = 'Replace';
  rinput.value = q0.replace;
  const replaceBtn = document.createElement('button');
  replaceBtn.type = 'button';
  replaceBtn.className = 'sp-text-btn';
  replaceBtn.textContent = 'Replace';
  replaceBtn.addEventListener('click', () => replaceNext(view));
  const allBtn = document.createElement('button');
  allBtn.type = 'button';
  allBtn.className = 'sp-text-btn';
  allBtn.textContent = 'All';
  allBtn.title = 'Replace all';
  allBtn.addEventListener('click', () => replaceAll(view));
  replaceRow.append(replaceBtn, allBtn);

  const pressed = (b: HTMLElement) => b.getAttribute('aria-pressed') === 'true';
  const commit = () => {
    const q = new SearchQuery({ search: input.value, replace: rinput.value, caseSensitive: pressed(caseT), wholeWord: pressed(wordT), regexp: pressed(regexT) });
    if (!q.eq(getSearchQuery(view.state))) view.dispatch({ effects: setSearchQuery.of(q) });
  };
  let countTimer: ReturnType<typeof setTimeout> | undefined;
  const refreshCount = () => {
    clearTimeout(countTimer);
    countTimer = setTimeout(() => {
      const q = getSearchQuery(view.state);
      const { index, total } = countMatches(view, q);
      count.textContent = q.search ? (total ? `${index} of ${total >= 9999 ? '9999+' : total}` : 'No results') : '';
      field.classList.toggle('has-error', !!q.search && !q.valid);
    }, 60);
  };
  input.addEventListener('input', () => {
    commit();
    refreshCount();
  });
  rinput.addEventListener('input', commit);
  const keys = (e: KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (e.target === rinput) (e.metaKey || e.ctrlKey ? replaceAll : replaceNext)(view);
      else (e.shiftKey ? findPrevious : findNext)(view);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeSearchPanel(view);
      view.focus();
    }
  };
  input.addEventListener('keydown', keys);
  rinput.addEventListener('keydown', keys);

  return {
    dom,
    top: true,
    mount() {
      input.focus();
      input.select();
      refreshCount();
    },
    update(u: ViewUpdate) {
      for (const tr of u.transactions) {
        for (const e of tr.effects) {
          if (e.is(setSearchQuery) && !e.value.eq(new SearchQuery({ search: input.value, replace: rinput.value, caseSensitive: pressed(caseT), wholeWord: pressed(wordT), regexp: pressed(regexT) }))) {
            input.value = e.value.search;
            rinput.value = e.value.replace;
            caseT.setAttribute('aria-pressed', String(e.value.caseSensitive));
            wordT.setAttribute('aria-pressed', String(e.value.wholeWord));
            regexT.setAttribute('aria-pressed', String(e.value.regexp));
          }
        }
      }
      if (u.docChanged || u.selectionSet) refreshCount();
    },
    destroy() {
      clearTimeout(countTimer);
      wantReplace.delete(view);
    },
  };
}
