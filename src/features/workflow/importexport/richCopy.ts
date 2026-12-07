import { slugify } from '@/editor/syntax/patterns';

/** Base64 grows data by 4/3, so this keeps inlined images under the default 2,000,000-char cap. */
export const MAX_INLINE_IMAGE_BYTES = 1_500_000;

export function isLocalBlobSrc(src: string): boolean {
  return /^blob:/i.test(src);
}

export interface RichCopyOptions {
  /** Images with a data URL longer than this many characters are replaced by their alt text. */
  maxImageChars?: number;
  /** How wikilinks appear: plain text, or `tessera://` links into the vault. */
  wikilinks?: 'text' | 'tessera';
  vaultName?: string;
}

const DROP = 'script,style,iframe,object,embed,link,meta,form,button,textarea,select,video,audio,source,.md-code-header,.md-callout-fold,.md-footnote-backref';
const STYLES: Record<string, string> = {
  h1: 'font-size:2em;font-weight:bold;margin:0.67em 0',
  h2: 'font-size:1.5em;font-weight:bold;margin:0.75em 0',
  h3: 'font-size:1.25em;font-weight:bold;margin:0.8em 0',
  table: 'border-collapse:collapse;margin:0.5em 0',
  th: 'border:1px solid #999;padding:4px 8px;text-align:left;font-weight:bold',
  td: 'border:1px solid #999;padding:4px 8px',
  pre: 'background:#f6f8fa;border:1px solid #ddd;padding:8px 12px;font-family:monospace;white-space:pre-wrap',
  code: 'font-family:monospace',
  blockquote: 'margin:0.5em 0;padding:0 1em;border-left:3px solid #ccc;color:#555',
};

/** The computed color of every highlighted token, so pasted code keeps its colors without the stylesheet. */
function inlineTokenColors(root: HTMLElement): void {
  const view = root.ownerDocument.defaultView;
  if (!view) return;
  for (const el of root.querySelectorAll<HTMLElement>('[class*="tok-"]')) {
    const c = view.getComputedStyle(el).color;
    if (c) el.style.color = c;
  }
}

/**
 * Turns rendered note HTML into self-contained markup for pasting into mail, Google Docs and Word:
 * inline styles, no scripts or event handlers, checkboxes as text and oversized images as alt text.
 */
export function toRichClipboardHtml(root: HTMLElement, opts: RichCopyOptions = {}): string {
  const max = opts.maxImageChars ?? 2_000_000;
  inlineTokenColors(root);
  root.querySelectorAll(DROP).forEach((e) => e.remove());
  const doc = root.ownerDocument;
  for (const box of root.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')) {
    box.replaceWith(doc.createTextNode(box.checked || box.hasAttribute('checked') ? '☑ ' : '☐ '));
  }
  root.querySelectorAll('input').forEach((e) => e.remove());
  for (const img of root.querySelectorAll('img')) {
    const src = img.getAttribute('src') ?? '';
    if (!src.startsWith('data:image/') || src.length > max) img.replaceWith(doc.createTextNode(img.getAttribute('alt') ? `[${img.getAttribute('alt')}]` : ''));
    else img.setAttribute('style', 'max-width:100%');
  }
  for (const a of root.querySelectorAll('a.internal-link')) {
    const target = a.getAttribute('data-href') ?? a.getAttribute('href') ?? a.textContent ?? '';
    if (opts.wikilinks === 'tessera') a.setAttribute('href', `tessera://open?vault=${encodeURIComponent(opts.vaultName ?? '')}&file=${encodeURIComponent(target)}`);
    else a.replaceWith(doc.createTextNode(a.textContent ?? ''));
  }
  for (const c of root.querySelectorAll<HTMLElement>('.md-callout')) {
    c.setAttribute('style', 'border:1px solid #888;border-left:4px solid #888;padding:6px 12px;margin:0.5em 0');
    c.querySelector('.md-callout-title')?.setAttribute('style', 'font-weight:bold');
  }
  for (const m of root.querySelectorAll<HTMLElement>('.md-math')) {
    if (!m.querySelector('.katex')) m.setAttribute('style', 'font-family:monospace');
  }
  for (const el of [root, ...root.querySelectorAll<HTMLElement>('*')]) {
    for (const attr of [...el.attributes]) {
      const n = attr.name.toLowerCase();
      if (n.startsWith('on') || n === 'contenteditable' || n === 'tabindex') el.removeAttribute(attr.name);
      else if ((n === 'href' || n === 'src') && /^\s*(javascript|vbscript):/i.test(attr.value)) el.removeAttribute(attr.name);
      // Remote references here would load when the pasted text is opened.
      else if (n === 'srcset' || (n === 'style' && /url\s*\(/i.test(attr.value))) el.removeAttribute(attr.name);
      else if (n === 'xlink:href' && !attr.value.startsWith('#')) el.removeAttribute(attr.name);
    }
    const base = STYLES[el.tagName.toLowerCase()];
    if (base && !(el.tagName === 'CODE' && el.parentElement?.tagName === 'PRE')) el.setAttribute('style', `${base};${el.getAttribute('style') ?? ''}`);
  }
  return root.innerHTML.trim();
}

/** Gives every heading a unique id and points `#Heading text` links within the note at it. */
export function addHeadingAnchors(root: HTMLElement): { level: number; text: string; id: string }[] {
  const used = new Set<string>([...root.querySelectorAll('[id]')].map((e) => e.id));
  const headings: { level: number; text: string; id: string }[] = [];
  const byText = new Map<string, string>();
  // A heading such as "fn 1" can share an id with a footnote; the footnote keeps it.
  const otherIds = new Set([...root.querySelectorAll(':not(h1,h2,h3,h4,h5,h6)[id]')].map((e) => e.id));
  for (const h of root.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6')) {
    const text = (h.textContent ?? '').trim();
    let id = h.id;
    if (!id || otherIds.has(id)) {
      const base = slugify(text) || 'section';
      id = base;
      for (let i = 1; used.has(id); i++) id = `${base}-${i}`;
      used.add(id);
      h.id = id;
    }
    headings.push({ level: Number(h.tagName[1]), text, id });
    if (!byText.has(text.toLowerCase())) byText.set(text.toLowerCase(), id);
  }
  for (const a of root.querySelectorAll('a[href^="#"]')) {
    const raw = a.getAttribute('href')!.slice(1);
    let frag = raw;
    try { frag = decodeURIComponent(raw); } catch { /* A literal % stays as written. */ }
    if (root.querySelector(`[id="${CSS.escape(frag)}"]`)) continue;
    const id = byText.get(frag.toLowerCase()) ?? byText.get(frag.replace(/-/g, ' ').toLowerCase());
    if (id) a.setAttribute('href', `#${id}`);
  }
  return headings;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** A nested list of links to the given headings, indented by heading level. */
export function buildToc(headings: { level: number; text: string; id: string }[]): string {
  if (!headings.length) return '';
  const min = Math.min(...headings.map((h) => h.level));
  const items = headings
    .map((h) => `<li style="margin-left:${(h.level - min) * 1.25}em"><a href="#${esc(h.id)}">${esc(h.text)}</a></li>`)
    .join('');
  return `<nav class="md-toc" aria-label="Contents"><ul style="list-style:none;padding-left:0">${items}</ul></nav>`;
}

/** Plain text for the text/plain flavor: block elements become line breaks. */
export function toPlainText(root: HTMLElement): string {
  const clone = root.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('br').forEach((b) => b.replaceWith('\n'));
  clone.querySelectorAll('p,div,li,h1,h2,h3,h4,h5,h6,pre,tr,blockquote').forEach((b) => b.append('\n'));
  return (clone.textContent ?? '').replace(/\n{3,}/g, '\n\n').trim();
}
