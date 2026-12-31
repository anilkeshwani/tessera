import type { App } from '@/core/app';
import { isMarkdown } from '@/core/path';
import { openExternalUrl } from '@/core/urls';
import { parseLinktext } from '@/editor/deps';
import { getCodeBlockProcessor } from '@/editor/render/registry';
import { renderMarkdown } from '@/editor/render/render';
import type { RenderHandle } from '@/editor/render/types';
import { platform } from '@/platform/platform';

// The agent's text can carry instructions injected through a note, so rendering it must not run a
// code block processor or fetch anything (an image URL can smuggle vault text out).
const FENCE = /^([ \t>*+-]*(?:\d+[.)][ \t]+)?(?:`{3,}|~{3,})[ \t]*)([^\s`{]+)/gm;

function prepare(text: string): string {
  const fenced = text.replace(FENCE, (all, open: string, lang: string) =>
    /[&\\]/.test(lang) || /^(?:mermaid|query)$/i.test(lang) || getCodeBlockProcessor(lang) ? `${open}text` : all);
  // Embeds would pull whole notes and remote media into the answer, so they render as links.
  return fenced.split(/(^[ \t]*(?:```|~~~)[\s\S]*?^[ \t]*(?:```|~~~)|`[^`\n]*`)/m).map((part, i) => (i % 2 ? part : part.replace(/!\[/g, '['))).join('');
}

function stripRemote(root: HTMLElement): void {
  for (const el of root.querySelectorAll('*')) {
    if (el.localName === 'iframe') {
      el.remove();
      continue;
    }
    for (const { name, value } of [...el.attributes]) {
      const n = name.toLowerCase();
      const loads = n === 'src' || n === 'srcset' || n === 'poster' || n === 'background' || ((n === 'href' || n === 'xlink:href') && el.localName !== 'a' && !value.startsWith('#'));
      if (loads ? !/^\s*(?:data|blob):/i.test(value) : n === 'style' ? /url|image|\\|@/i.test(value) : !n.startsWith('data-') && n !== 'title' && /url\s*\(/i.test(value)) {
        el.removeAttribute(name);
        if (loads && /^(?:img|source|video|audio|image)$/.test(el.localName)) el.remove();
      }
    }
  }
  for (const box of root.querySelectorAll('input')) box.disabled = true;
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
  // An inert document loads no resources, so remote URLs can be removed before anything fetches them.
  const box = document.implementation.createHTMLDocument('').createElement('div');
  const handle = renderMarkdown(app, prepare(text), '', box, { sync: true, static: true, frontmatter: 'source' });
  stripRemote(box);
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
    if (/^[a-z][a-z0-9+.-]*:/i.test(href)) openExternalUrl(href);
  }
}
