import { openExternalUrl } from '@/core/urls';
import { createEffect, createRoot } from 'solid-js';
import { displayLinkTitle } from '../displayLink';
import { parseWikilinkInner, wikilinkDisplay } from '../syntax/patterns';
import type { Token } from 'markdown-it';
import type { App } from '@/core/app';
import { platform } from '@/platform/platform';
import { embedKind, slugify } from '@/editor/syntax/patterns';
import { linkTypeColor, normalizeLinkType } from '@/core/metadata/linkTypes';
import { renderEmbed } from './embed';
import type { RenderEnv } from './env';
import { DetectionCache, highlightCode } from './highlight';
import { hydrateIcons, lucideIcon } from './icons';
import { brokenImagePlaceholder, watchImageErrors } from './images';
import { hrefToLinktext } from './plugins/links';
import { isExternalUrl } from '@/editor/syntax/patterns';
import { getMarkdownIt } from './markdown';
import { renderMath } from './math';
import { renderMermaid } from './mermaid';
import { setTaskStatus } from './plugins/tasks';
import { renderQuery } from './query';
import { getCodeBlockProcessor, getPostProcessors } from './registry';
import { sanitizeToFragment } from './sanitize';
import type { PostProcessorContext, RenderHandle, RenderOptions } from './types';
import { styleStaticTables } from '../live/tableStatic';
import '../live/tableStatic.css';

const SYNC_CHARS = 6000;
const SYNC_SECTIONS = 60;
const CHUNK_BUDGET_MS = 8;
/** A top-level list longer than this is split into sections of about this size. */
const LIST_SPLIT_CHARS = 6000;
/** Notes longer than this render sections near the viewport first (reading view only). */
const LAZY_MIN_CHARS = 40_000;
/** How far outside the viewport lazy sections render ahead of scrolling. */
const LAZY_MARGIN_PX = 1600;
/** Delay before lazy mode fills in the remaining sections in the background. */
const LAZY_FILL_DELAY_MS = 1500;

interface Section {
  /** Token range [start, end). */
  start: number;
  end: number;
  /** Tokens of a split list chunk; when set, used instead of the [start, end) range. */
  tokens?: Token[];
  /** Zero-based source lines, end exclusive, before lineOffset. */
  lineStart: number;
  lineEnd: number;
  chars: number;
  headingLevel: number;
  headingText: string;
  blockIds: string[];
  collapsed: boolean;
}

function lineStarts(text: string): number[] {
  const out = [0];
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) out.push(i + 1);
  return out;
}

function cloneToken(t: Token): Token {
  const c = Object.assign(Object.create(Object.getPrototypeOf(t) as object), t) as Token;
  c.attrs = t.attrs ? t.attrs.map(([k, v]) => [k, v] as [string, string]) : null;
  return c;
}

/**
 * Splits one top-level list (tokens [start, end)) into chunks of whole items, so a note that is
 * one long outline still renders a screen at a time. Ordered chunks continue the numbering.
 */
function splitList(tokens: Token[], start: number, end: number, offsetOf: (line: number) => number): Section[] | null {
  const open = tokens[start];
  const close = tokens[end - 1];
  const items: number[] = [];
  for (let k = start + 1; k < end - 1; k++) if (tokens[k].type === 'list_item_open' && tokens[k].level === open.level + 1) items.push(k);
  if (items.length < 2) return null;
  items.push(end - 1);
  const out: Section[] = [];
  const ordered = open.type === 'ordered_list_open';
  const firstNumber = Number(open.attrGet('start') ?? 1) || 1;
  let chunkStart = 0;
  for (let n = 0; n < items.length - 1; n++) {
    const from = items[chunkStart];
    const to = items[n + 1];
    const lineStart = tokens[from].map?.[0] ?? 0;
    const lineEnd = tokens[items[n]].map?.[1] ?? lineStart;
    const last = n === items.length - 2;
    if (!last && offsetOf(lineEnd) - offsetOf(lineStart) < LIST_SPLIT_CHARS) continue;
    const o = cloneToken(open);
    if (ordered) {
      const num = Number(tokens[from].info) || firstNumber + chunkStart;
      if (num !== 1) o.attrSet('start', String(num));
    }
    if (!last) o.attrJoin('class', 'md-list-split');
    o.map = [lineStart, lineEnd];
    out.push({
      start: from, end: to, tokens: [o, ...tokens.slice(from, to), close],
      lineStart, lineEnd, chars: offsetOf(lineEnd) - offsetOf(lineStart),
      headingLevel: 0, headingText: '', blockIds: [], collapsed: false,
    });
    chunkStart = n + 1;
  }
  return out.length > 1 ? out : null;
}

function splitSections(tokens: Token[], starts: number[], textLength: number): Section[] {
  const sections: Section[] = [];
  const offsetOf = (line: number): number => (line < starts.length ? starts[line] : textLength);
  let i = 0;
  let lastLine = 0;
  while (i < tokens.length) {
    const first = tokens[i];
    let end = i + 1;
    if (first.nesting === 1) {
      for (let depth = 1; end < tokens.length && depth > 0; end++) depth += tokens[end].nesting;
    }
    if ((first.type === 'bullet_list_open' || first.type === 'ordered_list_open') && first.level === 0 && first.map
      && offsetOf(first.map[1]) - offsetOf(first.map[0]) > 2 * LIST_SPLIT_CHARS) {
      const parts = splitList(tokens, i, end, offsetOf);
      if (parts) {
        for (const part of parts) {
          for (const t of part.tokens!) {
            const id = t.attrGet('data-block-id');
            if (id) part.blockIds.push(id);
          }
          sections.push(part);
        }
        lastLine = Math.max(lastLine, first.map[1]);
        i = end;
        continue;
      }
    }
    let lineStart = first.map?.[0];
    let lineEnd = first.map?.[1];
    if (lineStart === undefined || lineEnd === undefined) {
      lineStart = lastLine;
      lineEnd = Math.max(lastLine, starts.length);
    }
    const s: Section = {
      start: i, end, lineStart, lineEnd, chars: offsetOf(lineEnd) - offsetOf(lineStart),
      headingLevel: 0, headingText: '', blockIds: [], collapsed: false,
    };
    if (first.type === 'heading_open') {
      s.headingLevel = Number(first.tag.slice(1));
      s.headingText = tokens[i + 1]?.content ?? '';
    }
    for (let k = i; k < end; k++) {
      const id = tokens[k].attrGet('data-block-id');
      if (id) s.blockIds.push(id);
    }
    sections.push(s);
    lastLine = Math.max(lastLine, lineEnd);
    i = end;
  }
  return sections;
}

function findByAttr(root: ParentNode, attr: string, value: string): HTMLElement | null {
  for (const e of root.querySelectorAll<HTMLElement>(`[${attr}]`)) if (e.getAttribute(attr) === value) return e;
  return null;
}

function normHeading(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, ' ');
}

type IdleHandle = { cancel(): void };

function scheduleIdle(win: Window, fn: () => void): IdleHandle {
  const w = win as Window & { requestIdleCallback?: typeof requestIdleCallback; cancelIdleCallback?: typeof cancelIdleCallback };
  if (w.requestIdleCallback) {
    const id = w.requestIdleCallback(fn, { timeout: 200 });
    return { cancel: () => w.cancelIdleCallback?.(id) };
  }
  const id = setTimeout(fn, 4);
  return { cancel: () => clearTimeout(id) };
}

// A container rendered again must drop the listeners and pending work of its previous render.
const activeRenders = new WeakMap<HTMLElement, RenderHandle>();

function isModClick(e: MouseEvent): boolean {
  return platform.isApple ? e.metaKey : e.ctrlKey;
}

/**
 * Renders Markdown into `container` (emptied first, class `md-rendered` added). Long notes render
 * the first screen synchronously and the rest in idle chunks; `done` resolves once everything,
 * including embeds, math and diagrams, has settled.
 */
export function renderMarkdown(app: App, text: string, sourcePath: string, container: HTMLElement, opts: RenderOptions = {}): RenderHandle {
  const doc = container.ownerDocument;
  const win = doc.defaultView ?? window;
  const depth = opts.depth ?? 0;
  const lineOffset = opts.lineOffset ?? 0;
  const isStatic = !!opts.static;
  const detection = app.settings.store.editor.detectCodeLanguage !== false ? new DetectionCache() : undefined;
  const visited = opts.visited ?? new Set([sourcePath]);
  const md = getMarkdownIt({ breaks: !app.settings.store.editor.strictLineBreaks, plainHtml: opts.plainHtml });

  const resolved = new Map<string, boolean>();
  const env: RenderEnv = {
    displayLinkTitle: (link) => displayLinkTitle(app, link, sourcePath),
    sourcePath,
    lineOffset,
    static: isStatic,
    noProcessors: opts.noProcessors,
    linkEmbeds: opts.linkEmbeds,
    frontmatter: opts.frontmatter ?? app.settings.store.editor.properties,
    resolveLink: (p) => {
      let r = resolved.get(p);
      if (r === undefined) resolved.set(p, (r = app.metadata.resolve(p, sourcePath) !== null));
      return r;
    },
  };

  activeRenders.get(container)?.dispose();
  container.replaceChildren();
  container.classList.add('md-rendered');
  const tokens = md.parse(text, env);
  if (isStatic) styleStaticTables(tokens);
  const starts = lineStarts(text);
  const sections = splitSections(tokens, starts, text.length);
  if (!isStatic) for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.type !== 'table_open' || !token.map) continue;
    const [a, b] = token.map;
    let end = i + 1;
    while (end < tokens.length && tokens[end].type !== 'table_close') end++;
    token.type = 'html_block'; token.tag = ''; token.nesting = 0;
    token.content = '<div class="md-table-host" data-table-start="' + a + '" data-table-end="' + b + '"></div>';
    for (let j = i + 1; j <= end && j < tokens.length; j++) { tokens[j].type = 'html_block'; tokens[j].content = ''; }
    i = end;
  }
  const sectionEls: HTMLElement[] = [];
  const rendered: boolean[] = [];
  // Long reading-view notes get a placeholder per section, sized from its source, and render the
  // sections near the viewport first. Everything else (embeds, hover cards, print) renders in order.
  const lazy = !opts.sync && !isStatic && depth === 0 && !!opts.scrollRoot && typeof IntersectionObserver !== 'undefined' && text.length > LAZY_MIN_CHARS;
  let observer: IntersectionObserver | null = null;
  let fillTimer: ReturnType<typeof setTimeout> | undefined;
  let next = 0;
  let disposed = false;
  let idle: IdleHandle | null = null;
  let anyCollapsed = false;
  const pending: Promise<unknown>[] = [];
  const cleanups: (() => void)[] = [];
  if (!isStatic) cleanups.push(createRoot((dispose) => {
    let active = false;
    createEffect(() => {
      const titles = app.titles?.get();
      if (!titles && !active) return;
      active = !!titles;
      titles?.version();
      if (titles) app.settings.store.files.showTitlesForLinks;
      for (const anchor of container.querySelectorAll<HTMLElement>('[data-title-link]')) {
        const link = parseWikilinkInner(anchor.dataset.href ?? '');
        anchor.textContent = displayLinkTitle(app, link, sourcePath) ?? wikilinkDisplay(link);
      }
    });
    return dispose;
  }));
  const children: RenderHandle[] = [];

  let resolveDone!: () => void;
  const done = new Promise<void>((r) => (resolveDone = r));

  const ctx: PostProcessorContext = {
    app,
    sourcePath,
    getSectionInfo(el) {
      const sec = el.closest<HTMLElement>('.md-section');
      if (!sec || !container.contains(sec)) return null;
      return { text, lineStart: Number(sec.dataset.lineStart) - lineOffset, lineEnd: Number(sec.dataset.lineEnd) - lineOffset };
    },
    addCleanup(fn) {
      cleanups.push(fn);
    },
  };

  const track = (p: Promise<unknown> | void | undefined, onError?: (err: unknown) => void): void => {
    if (!p) return;
    pending.push(p.catch((err) => (onError ? onError(err) : console.error(err))));
  };

  const showProcessorError = (el: HTMLElement, err: unknown): void => {
    const box = doc.createElement('div');
    box.className = 'md-processor-error';
    box.textContent = `Code block processor failed: ${err instanceof Error ? err.message : String(err)}`;
    el.append(box);
  };

  const hydrateCodeBlock = (block: HTMLElement): void => {
    const lang = (block.dataset.lang ?? '').toLowerCase();
    const code = block.querySelector<HTMLElement>('code');
    const source = code?.textContent ?? '';
    const replace = (cls: string): HTMLElement => {
      const div = doc.createElement('div');
      div.className = cls;
      div.dataset.lang = lang;
      block.replaceWith(div);
      return div;
    };
    const highlight = () => { if (code) track(highlightCode(source, lang, code, block.hasAttribute('data-fenced') ? detection : undefined)); };
    if (opts.noProcessors) return highlight();
    const proc = lang ? getCodeBlockProcessor(lang) : undefined;
    if (proc) {
      const div = replace('md-codeblock-processor');
      try {
        track(proc(source, div, ctx) || undefined, (err) => showProcessorError(div, err));
      } catch (err) {
        showProcessorError(div, err);
      }
      return;
    }
    if (lang === 'mermaid') return track(renderMermaid(source, replace('md-mermaid')));
    if (lang === 'query') return track(renderQuery(app, source, replace('md-query'), { static: isStatic }));
    highlight();
  };

  let codeObserver: IntersectionObserver | null = null;
  const deferCode = opts.visibleCodeOnly && detection && !isStatic && typeof IntersectionObserver !== 'undefined';

  const hydrate = (el: HTMLElement): void => {
    for (const resource of opts.linkEmbeds ? [] : el.querySelectorAll<HTMLElement>('[data-vault-src]')) {
      const src = resource.dataset.vaultSrc!;
      delete resource.dataset.vaultSrc;
      const target = app.metadata.resolve(hrefToLinktext(src).split('#')[0], sourcePath);
      if (!target) {
        resource.replaceWith(brokenImagePlaceholder(doc, src, resource.getAttribute('alt') ?? ''));
        continue;
      }
      track(app.vault.resourceUrl(target).then((url) => {
        const release = () => { if (url.startsWith('blob:')) URL.revokeObjectURL(url); };
        if (disposed) release();
        else { cleanups.push(release); resource.setAttribute('src', url); }
      }), () => {
        if (!disposed) resource.replaceWith(brokenImagePlaceholder(doc, src, resource.getAttribute('alt') ?? ''));
      });
    }
    for (const table of el.querySelectorAll<HTMLElement>('.md-table-host')) {
      const a = Number(table.dataset.tableStart), b = Number(table.dataset.tableEnd);
      const source = text.slice(starts[a], starts[b] ?? text.length).replace(/\r?\n$/, '');
      table.dataset.position = String(starts[a]);
      track(import('../live/tableReading').then(({ readingTable }) => {
        if (!disposed) cleanups.push(readingTable(app, sourcePath, source, a + lineOffset, table, env.footnotes?.refs));
      }));
    }
    hydrateIcons(el);
    for (const img of el.querySelectorAll('img')) watchImageErrors(img);
    if (el.textContent?.includes('::')) labelTypedLinks(el);
    // An image alone in its paragraph is shown as a centered figure.
    for (const p of el.querySelectorAll('p')) {
      const only = p.childElementCount === 1 ? p.firstElementChild : null;
      if (!only || p.textContent?.trim()) continue;
      if (only.tagName === 'IMG' || (only.classList.contains('internal-embed') && embedKind((only as HTMLElement).dataset.src ?? '') === 'image')) p.classList.add('md-image-block');
    }
    for (const block of el.querySelectorAll<HTMLElement>('.md-code-block')) {
      if (deferCode && block.hasAttribute('data-fenced')) {
        if (!codeObserver) {
          codeObserver = new IntersectionObserver(entries => {
            if (disposed) return;
            for (const entry of entries) if (entry.isIntersecting) {
              codeObserver?.unobserve(entry.target);
              hydrateCodeBlock(entry.target as HTMLElement);
            }
          }, { root: opts.scrollRoot ?? null });
          cleanups.push(() => codeObserver?.disconnect());
        }
        codeObserver.observe(block);
      } else hydrateCodeBlock(block);
    }
    for (const m of opts.noProcessors ? [] : el.querySelectorAll<HTMLElement>('.md-math[data-tex]')) {
      track(renderMath(m.dataset.tex ?? '', m, m.classList.contains('md-math-block') || m.classList.contains('md-math-display')));
    }
    for (const e of opts.linkEmbeds ? [] : el.querySelectorAll<HTMLElement>('.internal-embed[data-src]')) {
      const onEmbedEdit = opts.onEmbedEdit;
      const edit = onEmbedEdit && !isStatic ? { onEdit: () => onEmbedEdit(e, e.dataset.src ?? '') } : undefined;
      const handle = renderEmbed(app, e.dataset.src ?? '', sourcePath, e, { alias: e.dataset.alias, depth: depth + 1, visited, static: isStatic, edit });
      children.push(handle);
      track(handle.done);
    }
    for (const pp of opts.noProcessors ? [] : getPostProcessors()) {
      try {
        track(pp(el, ctx) || undefined);
      } catch (err) {
        console.error('post processor failed', err);
      }
    }
  };

  const sectionShell = (i: number): HTMLElement => {
    const s = sections[i];
    const el = doc.createElement('div');
    el.className = 'md-section';
    el.dataset.lineStart = String(s.lineStart + lineOffset);
    el.dataset.lineEnd = String(Math.max(s.lineStart, s.lineEnd - 1) + lineOffset);
    if (s.headingLevel) el.dataset.headingLevel = String(s.headingLevel);
    return el;
  };

  const fillSection = (i: number, el: HTMLElement): void => {
    const s = sections[i];
    rendered[i] = true;
    el.append(sanitizeToFragment(md.renderer.render(s.tokens ?? tokens.slice(s.start, s.end), md.options, env), doc, (fragment) => {
      for (const resource of fragment.querySelectorAll('[src]')) {
        const src = resource.getAttribute('src')!;
        if (!src || isExternalUrl(src) || /^(?:data|blob):/i.test(src)) continue;
        resource.removeAttribute('src');
        resource.setAttribute('data-vault-src', src);
      }
    }));
    if (!el.firstChild) el.classList.add('is-empty');
    hydrate(el);
  };

  const renderSection = (i: number): void => {
    if (rendered[i]) return;
    if (lazy) {
      const el = sectionEls[i];
      observer?.unobserve(el);
      el.classList.remove('is-pending');
      el.style.removeProperty('height');
      fillSection(i, el);
      return;
    }
    const el = sectionShell(i);
    container.append(el);
    sectionEls[i] = el;
    fillSection(i, el);
  };

  /** Renders every section up to `last`, in order (eager mode) or as needed (lazy mode). */
  const renderUpTo = (last: number): void => {
    if (lazy) {
      for (let k = 0; k <= last && k < sections.length && !disposed; k++) renderSection(k);
      if (anyCollapsed) applyCollapse();
      return;
    }
    const from = next;
    while (next <= last && next < sections.length && !disposed) renderSection(next++);
    if (anyCollapsed && next > from) applyCollapse();
  };

  /** Renders section `i` and a few around it, so a jump target lands among real content. */
  const renderAround = (i: number): void => {
    if (!lazy) return renderUpTo(i);
    for (let k = Math.max(0, i - 4); k <= Math.min(sections.length - 1, i + 8) && !disposed; k++) renderSection(k);
    if (anyCollapsed) applyCollapse();
  };

  /** Pixel height a pending section reserves: source lines, wrapped at about 90 characters. */
  const estimateHeight = (s: Section): number => {
    let h = 0;
    for (let l = s.lineStart; l < s.lineEnd && l < starts.length; l++) {
      const len = (l + 1 < starts.length ? starts[l + 1] - 1 : text.length) - starts[l];
      h += len === 0 ? 0 : Math.ceil(len / 90) * 26;
    }
    return Math.max(24, h + (s.headingLevel ? 24 : 14));
  };

  const finish = async (): Promise<void> => {
    while (pending.length && !disposed) await Promise.allSettled(pending.splice(0));
    resolveDone();
  };

  const work = (): void => {
    idle = null;
    if (disposed) return;
    const t0 = performance.now();
    if (lazy) {
      while (next < sections.length && performance.now() - t0 < CHUNK_BUDGET_MS) renderSection(next++);
      if (anyCollapsed) applyCollapse();
    } else {
      while (next < sections.length && performance.now() - t0 < CHUNK_BUDGET_MS) renderUpTo(next);
    }
    if (next < sections.length) idle = scheduleIdle(win, work);
    else void finish();
  };

  function applyCollapse(): void {
    let hideLevel = 0;
    const count = lazy ? sections.length : next;
    for (let i = 0; i < count; i++) {
      const s = sections[i];
      if (s.headingLevel && hideLevel && s.headingLevel <= hideLevel) hideLevel = 0;
      sectionEls[i].classList.toggle('is-folded', hideLevel > 0);
      if (!hideLevel && s.collapsed) hideLevel = s.headingLevel;
    }
  }

  const sectionIndexOf = (el: Element): number => {
    const sec = el.closest('.md-section');
    return sec ? sectionEls.indexOf(sec as HTMLElement) : -1;
  };

  const sectionForLine = (line: number): number => {
    let lo = 0;
    let hi = sections.length - 1;
    let ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (sections[mid].lineStart <= line) {
        ans = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return ans;
  };

  const handle: RenderHandle = {
    done,
    ensureLine(line) {
      const i = sectionForLine(line);
      if (i < 0) return null;
      renderAround(i);
      return sectionEls[i] ?? null;
    },
    findSubpath(subpath) {
      const parts = subpath.replace(/^#/, '');
      if (parts.startsWith('^')) {
        const id = parts.slice(1);
        const i = sections.findIndex((s) => s.blockIds.includes(id));
        if (i < 0) return null;
        renderAround(i);
        return findByAttr(sectionEls[i], 'data-block-id', id);
      }
      const segs = parts.split('#').map(normHeading).filter(Boolean);
      if (!segs.length) return null;
      let k = 0;
      let prevLevel = 0;
      for (let i = 0; i < sections.length; i++) {
        const s = sections[i];
        if (!s.headingLevel) continue;
        const h = normHeading(s.headingText);
        if ((h === segs[k] || slugify(s.headingText) === segs[k]) && (k === 0 || s.headingLevel > prevLevel)) {
          prevLevel = s.headingLevel;
          if (++k === segs.length) {
            renderAround(i);
            return sectionEls[i].querySelector<HTMLElement>('h1, h2, h3, h4, h5, h6');
          }
        }
      }
      return null;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (activeRenders.get(container) === handle) activeRenders.delete(container);
      idle?.cancel();
      observer?.disconnect();
      clearTimeout(fillTimer);
      container.removeEventListener('click', onClick);
      container.removeEventListener('auxclick', onAuxClick);
      for (const c of children) c.dispose();
      for (const fn of cleanups.splice(0)) {
        try {
          fn();
        } catch (err) {
          console.error(err);
        }
      }
      resolveDone();
    },
  };

  const reveal = (el: HTMLElement | null): boolean => {
    if (!el) return false;
    el.scrollIntoView({ block: 'start' });
    el.classList.add('is-flashing');
    setTimeout(() => el.classList.remove('is-flashing'), 1200);
    return true;
  };

  const toggleTask = opts.onTaskToggle ?? ((line: number, status: string) => {
    app.vault.process(sourcePath, (t) => setTaskStatus(t, line, status)).catch((err) => {
      console.error(err);
      app.ui.notice('Could not update the task', { kind: 'error' });
    });
  });

  const openInternal = (a: HTMLElement, target: 'current' | 'tab' | 'split-right'): void => {
    const href = a.dataset.href ?? '';
    if (href.startsWith('#') && target === 'current' && reveal(handle.findSubpath(href))) return;
    void app.workspace.openLink(href, sourcePath, { target }).catch((err) => console.error(err));
  };

  function onClick(e: MouseEvent): void {
    const t = e.target as Element | null;
    if (!t?.closest || t.closest('.md-rendered') !== container) return;

    const checkbox = t.closest<HTMLInputElement>('input.task-list-item-checkbox');
    if (checkbox) {
      const li = checkbox.closest<HTMLElement>('.task-list-item');
      const line = Number(li?.dataset.line);
      if (!li || Number.isNaN(line)) return;
      // The HTML sanitizer trims the attribute, so an open task arrives as "" and not " ".
      const status = (li.dataset.task ?? '').trim() === '' ? 'x' : ' ';
      li.dataset.task = status;
      checkbox.dataset.task = status;
      checkbox.checked = status !== ' ';
      li.classList.toggle('is-checked', status !== ' ');
      toggleTask(line, status);
      return;
    }

    const copy = t.closest<HTMLElement>('.md-copy-code');
    if (copy) {
      const code = copy.closest('.md-code-block')?.querySelector('code')?.textContent ?? '';
      void win.navigator.clipboard?.writeText(code).then(() => {
        copy.replaceChildren(lucideIcon('check'));
        copy.classList.add('is-copied');
        setTimeout(() => {
          copy.replaceChildren(lucideIcon('copy'));
          copy.classList.remove('is-copied');
        }, 1500);
      });
      return;
    }

    const collapse = t.closest('.md-heading-collapse');
    if (collapse) {
      const i = sectionIndexOf(collapse);
      if (i < 0) return;
      const s = sections[i];
      s.collapsed = !s.collapsed;
      anyCollapsed ||= s.collapsed;
      collapse.closest('h1, h2, h3, h4, h5, h6')?.classList.toggle('is-collapsed', s.collapsed);
      applyCollapse();
      return;
    }

    const a = t.closest<HTMLAnchorElement>('a');
    const title = t.closest('.md-callout-title');
    if (title && !a) {
      const callout = title.closest('.callout');
      if (callout?.classList.contains('is-collapsible')) callout.classList.toggle('is-collapsed');
      return;
    }
    if (!a) return;

    if (a.classList.contains('tag')) {
      e.preventDefault();
      const tag = a.dataset.tag ?? a.textContent ?? '';
      if (app.commands.get('search:open')) app.commands.execute('search:open');
      win.dispatchEvent(new CustomEvent('tessera:search', { detail: { query: `tag:${tag}` } }));
      return;
    }
    const href = a.getAttribute('href') ?? '';
    if (a.classList.contains('md-footnote-backref') || (href.startsWith('#fn') && a.closest('.md-footnote-ref'))) {
      e.preventDefault();
      // Footnotes are the last section; a back link may point anywhere, so render all only then.
      if (lazy) for (let k = Math.max(0, sections.length - 3); k < sections.length; k++) renderSection(k);
      if (!lazy || !findByAttr(container, 'id', href.slice(1))) renderUpTo(sections.length - 1);
      reveal(findByAttr(container, 'id', href.slice(1)));
      return;
    }
    if (a.classList.contains('md-heading-anchor')) {
      e.preventDefault();
      reveal(findByAttr(container, 'id', href.slice(1)));
      return;
    }
    if (a.classList.contains('internal-link') && a.dataset.href !== undefined) {
      e.preventDefault();
      const mod = isModClick(e);
      openInternal(a, mod && e.altKey ? 'split-right' : mod ? 'tab' : 'current');
      return;
    }
    if (a.classList.contains('external-link') || /^[a-z][a-z0-9+.-]*:/i.test(href)) {
      e.preventDefault();
      openExternalUrl(href, win);
    }
  }

  function onAuxClick(e: MouseEvent): void {
    if (e.button !== 1) return;
    const t = e.target as Element | null;
    if (!t?.closest || t.closest('.md-rendered') !== container) return;
    const a = t.closest<HTMLElement>('a.internal-link[data-href]');
    if (!a) return;
    e.preventDefault();
    openInternal(a, 'tab');
  }

  if (!isStatic) {
    container.addEventListener('click', onClick);
    container.addEventListener('auxclick', onAuxClick);
  }

  activeRenders.set(container, handle);
  if (opts.sync) {
    renderUpTo(sections.length - 1);
  } else if (lazy) {
    const frag = doc.createDocumentFragment();
    for (let i = 0; i < sections.length; i++) {
      const el = sectionShell(i);
      el.classList.add('is-pending');
      el.style.height = `${estimateHeight(sections[i])}px`;
      sectionEls[i] = el;
      frag.append(el);
    }
    container.append(frag);
    let chars = 0;
    let k = 0;
    while (k < sections.length && chars < SYNC_CHARS && k < SYNC_SECTIONS) chars += sections[k++].chars;
    for (let i = 0; i < k; i++) renderSection(i);
    observer = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        renderSection(Number((e.target as HTMLElement).dataset.index));
      }
      if (anyCollapsed) applyCollapse();
    }, { root: opts.scrollRoot, rootMargin: `${LAZY_MARGIN_PX}px 0px` });
    for (let i = k; i < sections.length; i++) {
      sectionEls[i].dataset.index = String(i);
      observer.observe(sectionEls[i]);
    }
    // The rest fills in when the reader has settled, so copy all and print see the whole note.
    fillTimer = setTimeout(() => {
      if (!disposed) idle = scheduleIdle(win, work);
    }, LAZY_FILL_DELAY_MS);
  } else {
    let chars = 0;
    let k = 0;
    while (k < sections.length && chars < SYNC_CHARS && k < SYNC_SECTIONS) chars += sections[k++].chars;
    renderUpTo(k - 1);
  }
  // Lazy mode starts its background fill from the timer above; `work` then calls `finish`.
  if (!lazy) {
    if (next < sections.length) idle = scheduleIdle(win, work);
    else void finish();
  }

  return handle;
}

/** Renders `text` fully (static, math and diagrams included) and returns the HTML, for copy as HTML and print. */
export async function markdownToHtml(app: App, text: string, sourcePath: string): Promise<string> {
  const container = document.createElement('div');
  const handle = renderMarkdown(app, text, sourcePath, container, { sync: true, static: true });
  await handle.done;
  handle.dispose();
  return container.innerHTML;
}

const TYPED_KEY = /(^|\n)([\p{L}\p{N}][\p{L}\p{N}\p{M} _-]*)::[ \t]+$/u;

/**
 * Reading view counterpart of live preview's typed link labels: a `key::` directly before an
 * internal link becomes a muted label in the type's color.
 */
function labelTypedLinks(el: HTMLElement): void {
  const walker = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const hits: { node: Text; m: RegExpExecArray; type: string }[] = [];
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    const next = n.nextSibling;
    if (!(next instanceof HTMLElement) || !next.matches('a.internal-link') || n.parentElement?.closest('code, pre, .md-link-type')) continue;
    const m = TYPED_KEY.exec(n.data);
    const type = m && normalizeLinkType(m[2]);
    if (m && type) hits.push({ node: n, m, type });
  }
  for (const { node, m, type } of hits) {
    const start = m.index + m[1].length;
    const label = node.splitText(start);
    const rest = label.splitText(m[2].length + 2);
    const span = el.ownerDocument.createElement('span');
    span.className = 'md-link-type';
    span.style.setProperty('--lt-color', linkTypeColor(type));
    span.textContent = label.data;
    label.replaceWith(span);
    void rest;
  }
}

