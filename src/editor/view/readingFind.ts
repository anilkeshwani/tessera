import './readingFind.css';
import { iconButton, toggle } from '../cm/searchPanel';
import type { ReadingFindTarget } from './readingFindHost';
import {
  bodyStartLine, countLabel, findMatches, firstAtOrAfter, foldForFind, foldQuery, lineAt, lineStarts, step, type FoldedText,
} from './readingFindMatch';

export interface ReadingFind {
  open(): void;
  isOpen(): boolean;
  step(dir: 1 | -1): void;
  refresh(): void;
  close(): void;
  dispose(): void;
}

interface Highlights {
  all: Highlight;
  current: Highlight;
}

// The highlight registry is global, so every reading view shares one pair and removes only its own ranges.
function sharedHighlights(): Highlights | null {
  if (typeof CSS === 'undefined' || !CSS.highlights || typeof Highlight === 'undefined') return null;
  const get = (name: string, priority: number): Highlight => {
    let h = CSS.highlights.get(name);
    if (!h) {
      h = new Highlight();
      h.priority = priority;
      CSS.highlights.set(name, h);
    }
    return h;
  };
  return { all: get('reading-find', 0), current: get('reading-find-current', 1) };
}

const SKIP = '.internal-embed, style, script';

/** Ranges of `query` (already folded) in the rendered text of `el`. Embedded notes are skipped: their text is not in this note's source. */
function domMatches(el: HTMLElement, query: string, caseSensitive: boolean): Range[] {
  const nodes: Text[] = [];
  const starts: number[] = [];
  let text = '';
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => n.nodeType === 3 ? NodeFilter.FILTER_ACCEPT : (n as Element).matches(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP,
  });
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = n as Text;
    if (!t.data) continue;
    nodes.push(t);
    starts.push(text.length);
    text += t.data;
  }
  if (!nodes.length) return [];
  const at = (pos: number, end: boolean): [Text, number] => {
    let k = lineAt(starts, pos);
    // An end offset on a node boundary belongs to the node before it.
    if (end && k > 0 && starts[k] === pos) k--;
    return [nodes[k], pos - starts[k]];
  };
  return findMatches(foldForFind(text, caseSensitive), query).map((m) => {
    const r = document.createRange();
    r.setStart(...at(m.from, false));
    r.setEnd(...at(m.to, true));
    return r;
  });
}

export function createReadingFind(t: ReadingFindTarget): ReadingFind {
  const hl = sharedHighlights();
  let open = false;
  let disposed = false;

  let source = '';
  let starts: number[] = [];
  let folded: FoldedText | null = null;
  let foldedCase = false;
  let query = '';
  /** Source line of every match, in order. */
  let lines: number[] = [];
  let current = -1;

  const sectionRanges = new Map<HTMLElement, Range[]>();
  const visible = new Set<HTMLElement>();
  const dirty = new Set<HTMLElement>();
  let currentRange: Range | null = null;
  let frame = 0;

  // Bar markup mirrors the editor's find panel so both share the .sp-* styles.
  const bar = document.createElement('div');
  bar.className = 'rf-bar';
  const panel = bar.appendChild(document.createElement('div'));
  panel.className = 'sp-panel';
  const row = panel.appendChild(document.createElement('div'));
  row.className = 'sp-row';
  // Stands in for the editor panel's replace toggle so the two fields line up.
  row.appendChild(document.createElement('span')).className = 'sp-spacer';
  const field = row.appendChild(document.createElement('div'));
  field.className = 'sp-field';
  const input = field.appendChild(document.createElement('input'));
  input.className = 'sp-input';
  input.placeholder = 'Find';
  input.setAttribute('aria-label', 'Find in note');
  const count = field.appendChild(document.createElement('span'));
  count.className = 'sp-count';
  const caseT = toggle('Aa', 'Match case', () => search(true));
  field.appendChild(caseT);
  row.append(
    iconButton('arrow-up', 'Previous match', () => api.step(-1)),
    iconButton('arrow-down', 'Next match', () => api.step(1)),
    iconButton('x', 'Close', () => api.close()),
  );
  const caseSensitive = () => caseT.getAttribute('aria-pressed') === 'true';

  input.addEventListener('input', () => search(true));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      api.step(e.shiftKey ? -1 : 1);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      api.close();
    }
  });

  const sections = (): HTMLElement[] => [...t.host().querySelectorAll<HTMLElement>(':scope > .md-section')];
  const sectionLines = (sec: HTMLElement): [number, number] => [Number(sec.dataset.lineStart), Number(sec.dataset.lineEnd)];
  /** Index of the first match in `sec` and how many there are, by source line. */
  const sourceSpan = (sec: HTMLElement): [number, number] => {
    const [a, b] = sectionLines(sec);
    const first = firstAtOrAfter(lines, a);
    return [first, firstAtOrAfter(lines, b + 1) - first];
  };

  const io = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver((entries) => {
    for (const e of entries) {
      const el = e.target as HTMLElement;
      if (e.isIntersecting) {
        visible.add(el);
        if (!sectionRanges.has(el)) dirty.add(el);
      } else visible.delete(el);
    }
    schedule();
  }, { root: t.scroll(), rootMargin: '100% 0px' });

  // Lazy sections fill in, and math or code highlighting replace nodes, after ranges were built.
  const mo = new MutationObserver((records) => {
    for (const rec of records) {
      const node = rec.target.nodeType === 1 ? rec.target as Element : rec.target.parentElement;
      const sec = node?.closest<HTMLElement>('.md-section');
      if (sec && sec.parentElement === t.host()) dirty.add(sec);
    }
    if (dirty.size) schedule();
  });

  const modeWatch = new MutationObserver(() => {
    if (t.root().dataset.mode !== 'reading') api.close();
  });

  const clearSection = (sec: HTMLElement) => {
    const old = sectionRanges.get(sec);
    if (old && hl) for (const r of old) hl.all.delete(r);
    sectionRanges.delete(sec);
  };

  const clearAll = () => {
    for (const sec of [...sectionRanges.keys()]) clearSection(sec);
    if (currentRange && hl) hl.current.delete(currentRange);
    currentRange = null;
    visible.clear();
    dirty.clear();
    io?.disconnect();
    cancelAnimationFrame(frame);
    frame = 0;
  };

  const highlightSection = (sec: HTMLElement): Range[] => {
    clearSection(sec);
    if (sec.classList.contains('is-pending') || !sec.isConnected) return [];
    const ranges = sourceSpan(sec)[1] ? domMatches(sec, foldQuery(query, caseSensitive()), caseSensitive()) : [];
    sectionRanges.set(sec, ranges);
    if (hl) for (const r of ranges) hl.all.add(r);
    return ranges;
  };

  /** The section holding the current match, rendering it if needed. */
  const currentSection = (): HTMLElement | null => (current < 0 ? null : t.reading()?.ensureLine(lines[current]) ?? null);

  /** Pairs the current source match with the DOM match of the same order in its section. */
  const markCurrent = (sec: HTMLElement | null): Range | null => {
    if (currentRange && hl) hl.current.delete(currentRange);
    currentRange = null;
    if (!sec) return null;
    const ranges = sectionRanges.get(sec) ?? highlightSection(sec);
    if (!ranges.length) return null;
    const k = Math.min(current - sourceSpan(sec)[0], ranges.length - 1);
    currentRange = ranges[Math.max(0, k)];
    hl?.current.add(currentRange);
    return currentRange;
  };

  const flush = () => {
    frame = 0;
    if (!open) return;
    const cur = currentRange?.startContainer.parentElement?.closest<HTMLElement>('.md-section') ?? null;
    let curDirty = false;
    for (const sec of dirty) {
      if (!visible.has(sec) && !sectionRanges.has(sec)) continue;
      highlightSection(sec);
      if (sec === cur) curDirty = true;
    }
    dirty.clear();
    if (curDirty || (cur && !cur.isConnected)) markCurrent(currentSection());
  };

  const schedule = () => {
    if (!frame && open) frame = requestAnimationFrame(flush);
  };

  const center = (sec: HTMLElement, range: Range | null) => {
    const scroll = t.scroll();
    const s = scroll.getBoundingClientRect();
    const r = (range ?? sec).getBoundingClientRect();
    // A match in a folded section has no box.
    if (!r.width && !r.height) return;
    const mid = range ? r.top + r.height / 2 : r.top;
    scroll.scrollTop += mid - (s.top + s.height / 2);
  };

  const reveal = () => {
    count.textContent = countLabel(query, current, lines.length);
    const sec = currentSection();
    const range = markCurrent(sec);
    if (!sec) return;
    center(sec, range);
    // Sections above the target can fill in after the jump and change their height, so check again.
    let tries = 2;
    const settle = () => {
      if (!open || currentRange !== range || tries-- <= 0) return;
      center(sec, range);
      requestAnimationFrame(settle);
    };
    requestAnimationFrame(settle);
  };

  /** Zero-based source line at the top of the visible part of reading view. */
  const topLine = (): number => {
    const top = t.scroll().getBoundingClientRect().top;
    for (const sec of sections()) {
      const r = sec.getBoundingClientRect();
      if (r.bottom > top + 1 && r.height > 0) return sectionLines(sec)[0];
    }
    return 0;
  };

  /** Recomputes the matches; `jump` also scrolls to the current one. */
  const search = (jump: boolean) => {
    if (!open) return;
    query = input.value;
    const cs = caseSensitive();
    if (!folded || foldedCase !== cs) {
      folded = foldForFind(source, cs);
      foldedCase = cs;
    }
    const host = t.host();
    // Frontmatter shows as properties or not at all unless the renderer printed it as text.
    const fmShown = !!host.querySelector(':scope > .md-section[data-line-start="0"] :is([data-frontmatter], .md-properties)');
    const minLine = fmShown ? 0 : bodyStartLine(source);
    // Searching again stays near the current match, so typing does not pull the view back to the top.
    const anchor = current >= 0 && current < lines.length ? lines[current] : topLine();
    lines = findMatches(folded, foldQuery(query, cs)).map((m) => lineAt(starts, m.from)).filter((l) => l >= minLine);
    clearAll();
    current = lines.length ? firstAtOrAfter(lines, anchor) % lines.length : -1;
    if (io) {
      for (const sec of sections()) if (sourceSpan(sec)[1]) io.observe(sec);
    }
    if (jump) reveal();
    else {
      count.textContent = countLabel(query, current, lines.length);
      markCurrent(currentSection());
    }
  };

  const loadSource = () => {
    source = t.text();
    starts = lineStarts(source);
    folded = null;
  };

  const api: ReadingFind = {
    isOpen: () => open,
    open() {
      if (disposed) return;
      const scroll = t.scroll();
      const sel = window.getSelection();
      const picked = sel && sel.rangeCount && scroll.contains(sel.anchorNode) ? sel.toString() : '';
      if (picked.trim() && !picked.includes('\n')) input.value = picked;
      bar.classList.toggle('is-readable', t.host().classList.contains('is-readable'));
      if (!open) {
        open = true;
        t.root().insertBefore(bar, scroll);
        mo.observe(t.host(), { childList: true, subtree: true, characterData: true });
        modeWatch.observe(t.root(), { attributes: true, attributeFilter: ['data-mode'] });
        loadSource();
        search(true);
      } else if (input.value !== query) search(true);
      input.focus();
      input.select();
    },
    step(dir) {
      if (!open) return api.open();
      if (!lines.length) {
        input.focus();
        return;
      }
      current = step(current, lines.length, dir);
      reveal();
    },
    refresh() {
      if (!open) return;
      bar.classList.toggle('is-readable', t.host().classList.contains('is-readable'));
      loadSource();
      search(false);
    },
    close() {
      if (!open) return;
      open = false;
      clearAll();
      mo.disconnect();
      modeWatch.disconnect();
      current = -1;
      const hadFocus = bar.contains(document.activeElement);
      bar.remove();
      if (hadFocus) t.scroll().focus({ preventScroll: true });
    },
    dispose() {
      api.close();
      disposed = true;
    },
  };
  return api;
}
