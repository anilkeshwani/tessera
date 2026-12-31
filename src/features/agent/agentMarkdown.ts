import DOMPurify from 'dompurify';
import type { Token } from 'markdown-it';
import type { App } from '@/core/app';
import { isMarkdown } from '@/core/path';
import { openExternalUrl } from '@/core/urls';
import { codeLanguage, isPlainCode } from '@/editor/code/languages';
import { parseLinktext } from '@/editor/deps';
import { hydrateIcons } from '@/editor/render/icons';
import { getMarkdownIt } from '@/editor/render/markdown';
import { getCodeBlockProcessor } from '@/editor/render/registry';
import { renderMarkdown } from '@/editor/render/render';
import type { RenderHandle } from '@/editor/render/types';
import { platform } from '@/platform/platform';

// The agent's text can carry instructions injected through a note, so rendering it must not run a
// code block processor or fetch anything (an image URL can smuggle vault text out).
const FORBIDDEN_TAGS = [
  'script', 'style', 'link', 'iframe', 'frame', 'object', 'embed', 'video', 'audio', 'source', 'track', 'picture', 'img',
  'svg', 'math', 'form', 'input', 'button', 'base', 'meta', 'template',
];
const LOADING_ATTRS = ['style', 'src', 'srcset', 'background', 'poster', 'ping', 'action', 'formaction', 'data', 'xlink:href'];
const HTML_NS = 'http://www.w3.org/1999/xhtml';

const PURIFY = { IN_PLACE: true, USE_PROFILES: { html: true }, FORBID_TAGS: FORBIDDEN_TAGS, FORBID_ATTR: LOADING_ATTRS };

let purifierWorks: boolean | undefined;

/** False in DOM emulations where DOMPurify cannot run, as used by some tests. */
function purifies(): boolean {
  if (purifierWorks === undefined) {
    const probe = document.createElement('div');
    probe.innerHTML = '<b>a</b><script>b</script>';
    try {
      DOMPurify.sanitize(probe, PURIFY);
      purifierWorks = probe.innerHTML === '<b>a</b>';
    } catch {
      purifierWorks = false;
    }
  }
  return purifierWorks;
}

/** Strips from rendered agent text everything that could load a resource or leave the app unasked. Changes `root` in place. */
export function sanitizeAgentDom(root: HTMLElement): void {
  if (purifies()) DOMPurify.sanitize(root, PURIFY);
  // Checked again by hand, so the guarantees do not depend on DOMPurify's configuration or DOM support.
  for (const el of root.querySelectorAll('*')) {
    if (el.namespaceURI !== HTML_NS || FORBIDDEN_TAGS.includes(el.localName)) {
      el.remove();
      continue;
    }
    for (const { name, value } of [...el.attributes]) {
      if (/^on/i.test(name) || LOADING_ATTRS.includes(name.toLowerCase()) || /\\|url\(/i.test(value)) el.removeAttribute(name);
    }
    if (el.localName !== 'a') {
      el.removeAttribute('href');
      continue;
    }
    const href = el.getAttribute('href') ?? '';
    // A note link opens from data-href; its linktext as an href could be protocol-relative.
    if (el.classList.contains('internal-link') && el.hasAttribute('data-href')) el.setAttribute('href', '#');
    else if (!/^(?:https?:\/\/|#)/i.test(href)) el.removeAttribute('href');
  }
}

// Any nesting of quote, list and footnote markers may precede a fence.
const FENCE_OPEN = /^((?:[ \t]|>|[-*+](?=[ \t])|\d{1,9}[.)](?=[ \t])|\[\^[^\]\s]*\]:)*)(`{3,}|~{3,})([^\n]*)$/gm;
const RUNNABLE = /^(?:mermaid|query|math|base|tasks)$/i;
/** Escapes and code or math spans (kept), then image markers and HTML openers (defused). */
const INLINE = /(\\[\s\S])|(`+)(?!`)(?:(?!\n[ \t]*\n)[\s\S])*?(?<!`)\2(?!`)|(\$\$?)[^$\n]*?\3|(!+\[)|(<(?!https?:|mailto:)(?=[A-Za-z!?/]))/g;

/** The info string a fence may keep in a note: a language that only highlights, else "text". */
function noteLanguage(info: string): string {
  const lang = info.trim().split(/\s+/)[0];
  if (!lang) return '';
  const known = /^[\w+#-]+$/.test(lang) && !RUNNABLE.test(lang) && !getCodeBlockProcessor(lang) && (isPlainCode(lang) || codeLanguage(lang));
  return known ? lang : 'text';
}

function parseNote(markdown: string): Token[] {
  // The lead line keeps a leading "---" from reading as frontmatter, which it is not below a note's title.
  return getMarkdownIt({ breaks: false }).parse(`x\n\n${markdown}`, {});
}

/** Line ranges that the reading view would fetch or run something from, per its own parser. Null when a place is unknown. */
function liveRanges(markdown: string): ([number, number] | null)[] {
  const out: ([number, number] | null)[] = [];
  let at: [number, number] | null = null;
  const visit = (tokens: Token[]) => {
    for (const t of tokens) {
      if (t.map) at = [t.map[0] - 2, t.map[1] - 2];
      // Footnotes are moved to the end and some of their tokens carry no position.
      else if (t.type === 'footnote_open') at = null;
      const runs = t.type === 'fence' && noteLanguage(t.info) !== t.info.trim();
      if (runs || /^(?:html_block|html_inline|image|wikiembed|video_embed)$/.test(t.type)) out.push(at);
      if (t.children) visit(t.children);
    }
  };
  visit(parseNote(markdown));
  return out;
}

/** Agent text with no code, math, comment, HTML or embed syntax left, so it is inert wherever it lands. */
export function literalAgentText(text: string): string {
  return text.replace(/[\\`~$%]/g, '\\$&').replace(/!+\[/g, '[').replace(/</g, '&lt;');
}

/**
 * For agent text written into a note, where the reading view would fetch and run what it holds: raw
 * HTML shows as text, embeds become links and fences that could run are tagged as text.
 */
export function defangAgentText(text: string): string {
  const tagged = text.replace(FENCE_OPEN, (all, prefix: string, fence: string, info: string) =>
    fence[0] === '`' && info.includes('`') ? all : `${prefix}${fence}${noteLanguage(info)}`);
  const lines = tagged.split('\n');
  const code = new Set<number>();
  for (const t of parseNote(tagged)) {
    if ((t.type === 'fence' || t.type === 'code_block') && t.map) for (let i = t.map[0]; i < t.map[1]; i++) code.add(i - 2);
  }
  const chunks: { code: boolean; lines: string[] }[] = [];
  lines.forEach((line, i) => {
    const last = chunks.at(-1);
    if (last && last.code === code.has(i)) last.lines.push(line);
    else chunks.push({ code: code.has(i), lines: [line] });
  });
  const safe = chunks.map((c) => {
    const part = c.lines.join('\n');
    return c.code ? part : part.replace(INLINE, (all, _e, _b, _m, image, html) => (image ? '[' : html ? '&lt;' : all));
  }).join('\n');
  return liveRanges(safe).length ? literalAgentText(text) : safe;
}

export interface NotePart {
  text: string;
  /** Set on parts with agent text: what replaces `text` when the whole note would run some of it. */
  literal?: string;
}

/** Joins note blocks after `before`, checking them in context since an open construct in one can change the next. */
export function joinNoteParts(parts: NotePart[], before = ''): string {
  const current = parts.map((p) => ({ ...p }));
  for (;;) {
    const body = current.map((p) => p.text).join('\n\n');
    const ranges = liveRanges(before + body);
    let line = before.split('\n').length - 1;
    let changed = false;
    for (const part of current) {
      const end = line + part.text.split('\n').length;
      if (part.literal !== undefined && ranges.some((r) => !r || (r[0] < end && r[1] > line))) {
        part.text = part.literal;
        part.literal = undefined;
        changed = true;
      }
      line = end + 1;
    }
    if (!changed) return body;
  }
}

/** Marks links to notes the agent was never shown, so a confident citation of one stands out. */
export function markUnverified(app: App, root: HTMLElement, wasRead: (path: string) => boolean): void {
  for (const a of root.querySelectorAll<HTMLElement>('a.internal-link[data-href]')) {
    const { path } = parseLinktext(a.dataset.href ?? '');
    const target = path ? app.metadata.resolve(path, '') : null;
    if (!target || !isMarkdown(target) || wasRead(target)) continue;
    a.classList.add('ag-unverified');
    a.title = 'The agent did not read this note in this conversation';
  }
}

/** Replaces the content of `host` with the rendered answer. */
export function renderAgentMarkdown(app: App, text: string, host: HTMLElement, wasRead: (path: string) => boolean): RenderHandle {
  // An inert document loads no resources while the answer is rendered and sanitized.
  const box = document.implementation.createHTMLDocument('').createElement('div');
  const handle = renderMarkdown(app, text, '', box, { sync: true, static: true, frontmatter: 'source', plainHtml: true, noProcessors: true, linkEmbeds: true });
  for (const task of box.querySelectorAll<HTMLInputElement>('input.task-list-item-checkbox')) task.replaceWith(task.dataset.task === ' ' ? '[ ] ' : `[${task.dataset.task}] `);
  sanitizeAgentDom(box);
  // Callout icons are SVG, so the sanitizer removed them; they come from the app, not the text.
  hydrateIcons(box);
  markUnverified(app, box, wasRead);
  host.replaceChildren(box);
  return handle;
}

/** Link clicks as in reading view. A static render has no handlers of its own. */
export function followLink(app: App, ev: MouseEvent): void {
  const a = (ev.target as Element | null)?.closest?.<HTMLAnchorElement>('.md-rendered a');
  if (!a || (ev.type === 'auxclick' && ev.button !== 1)) return;
  ev.preventDefault();
  const linktext = a.dataset.href;
  if (a.classList.contains('tag')) {
    if (app.commands.get('search:open')) app.commands.execute('search:open');
    window.dispatchEvent(new CustomEvent('tessera:search', { detail: { query: `tag:${a.dataset.tag ?? a.textContent ?? ''}` } }));
  } else if (a.classList.contains('internal-link') && linktext !== undefined) {
    const mod = platform.isApple ? ev.metaKey : ev.ctrlKey;
    const target = mod && ev.altKey ? 'split-right' : mod || ev.button === 1 ? 'tab' : 'current';
    void app.workspace.openLink(linktext, '', { target, origin: 'link' }).catch((err) => app.ui.notice(`Could not open the link: ${(err as Error).message}`, { kind: 'error' }));
  } else {
    const href = a.getAttribute('href') ?? '';
    if (/^https?:/i.test(href)) openExternalUrl(href);
  }
}
