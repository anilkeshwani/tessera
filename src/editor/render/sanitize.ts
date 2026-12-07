import DOMPurify, { type Config, type DOMPurify as Purifier } from 'dompurify';

const CONFIG: Config & { RETURN_DOM_FRAGMENT: true } = {
  ADD_TAGS: ['iframe', 'audio', 'video', 'source', 'details', 'summary'],
  ADD_ATTR: ['target', 'allow', 'allowfullscreen', 'frameborder', 'loading', 'controls', 'open'],
  FORBID_TAGS: ['script', 'style', 'form', 'object', 'embed', 'base', 'meta', 'link'],
  ALLOW_DATA_ATTR: true,
  // DOMPurify's default list plus obsidian: and tessera:, which the app handles itself (core/urls.ts).
  ALLOWED_URI_REGEXP: /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp|matrix|obsidian|tessera):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i,
  RETURN_DOM_FRAGMENT: true,
};

/** null when DOMPurify fails its self-check in this window (some DOM emulations used in tests). */
const purifiers = new WeakMap<Window, Purifier | null>();

function purifierFor(win: Window): Purifier | null {
  if (purifiers.has(win)) return purifiers.get(win)!;
  let p: Purifier | null = DOMPurify(win as unknown as Window & typeof globalThis);
  try {
    const probe = p.sanitize('<b>a</b><i>b</i><script>c</script>');
    if (!p.isSupported || probe !== '<b>a</b><i>b</i>') p = null;
  } catch {
    p = null;
  }
  purifiers.set(win, p);
  return p;
}

const DROP_WITH_CONTENT = new Set([
  'script', 'style', 'form', 'object', 'embed', 'base', 'meta', 'link', 'template', 'noscript', 'title', 'head',
  'frame', 'frameset', 'applet', 'textarea', 'select', 'option', 'math', 'svg',
]);
const ALLOWED_TAGS = new Set([
  'a', 'abbr', 'b', 'bdi', 'bdo', 'blockquote', 'br', 'button', 'caption', 'cite', 'code', 'col', 'colgroup', 'dd', 'del',
  'details', 'dfn', 'div', 'dl', 'dt', 'em', 'figcaption', 'figure', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'i',
  'iframe', 'img', 'input', 'ins', 'kbd', 'label', 'li', 'mark', 'ol', 'p', 'picture', 'pre', 'q', 'rp', 'rt', 'ruby', 's',
  'samp', 'section', 'small', 'source', 'span', 'strike', 'strong', 'sub', 'summary', 'sup', 'table', 'tbody', 'td',
  'tfoot', 'th', 'thead', 'time', 'tr', 'u', 'ul', 'var', 'video', 'audio', 'wbr', 'center', 'font', 'article', 'aside',
  'header', 'footer', 'nav', 'main',
]);
const ALLOWED_ATTRS = new Set([
  'class', 'id', 'href', 'src', 'alt', 'title', 'width', 'height', 'colspan', 'rowspan', 'align', 'start', 'type',
  'checked', 'disabled', 'target', 'rel', 'style', 'controls', 'open', 'allow', 'allowfullscreen', 'frameborder',
  'loading', 'lang', 'dir', 'reversed', 'value', 'datetime', 'color', 'face', 'size', 'span', 'scope', 'srcset', 'poster',
  'loop', 'muted', 'preload', 'cite',
]);
const URL_ATTRS = new Set(['href', 'src', 'poster', 'cite', 'srcset']);
/** Known safe schemes, or no scheme at all (relative paths, "#anchors", link text with spaces). */
const SAFE_URL = /^(?:(?:https?|mailto|tel|obsidian|blob|app|capacitor):|[^a-z]|[a-z0-9+.-]*(?:[^a-z0-9+.\-:]|$))/i;

/** Strict allowlist sanitizer, used only where DOMPurify cannot run correctly. */
function fallbackSanitize(html: string, doc: Document): DocumentFragment {
  const tpl = doc.createElement('template');
  tpl.innerHTML = html;
  const walk = (parent: ParentNode): void => {
    for (const node of [...parent.childNodes]) {
      if (node.nodeType === 8) {
        node.remove();
        continue;
      }
      if (node.nodeType !== 1) continue;
      const el = node as Element;
      const tag = el.tagName.toLowerCase();
      if (DROP_WITH_CONTENT.has(tag)) {
        el.remove();
        continue;
      }
      walk(el);
      if (!ALLOWED_TAGS.has(tag)) {
        el.replaceWith(...el.childNodes);
        continue;
      }
      for (const attr of [...el.attributes]) {
        const name = attr.name.toLowerCase();
        const allowed = ALLOWED_ATTRS.has(name) || name.startsWith('data-') || name.startsWith('aria-');
        const unsafeUrl = URL_ATTRS.has(name) && !SAFE_URL.test(attr.value.replace(/[\s\u0000-\u001f]/g, ''));
        if (!allowed || unsafeUrl) el.removeAttribute(attr.name);
      }
    }
  };
  walk(tpl.content);
  return tpl.content;
}

/**
 * Sanitizes rendered HTML into a fragment owned by `doc`. Event handlers, scripts and styles are
 * removed; iframes keep only https sources; inputs other than checkboxes are dropped.
 */
export function sanitizeToFragment(html: string, doc: Document = document, prepare?: (fragment: DocumentFragment) => void): DocumentFragment {
  const win = doc.defaultView ?? window;
  const purifier = purifierFor(win);
  if (/\son\w+\s*=|<(?:img|audio|video|source)\b/i.test(html)) {
    // Template contents stay inert while handlers and local resource URLs are removed.
    const template = doc.createElement('template');
    template.innerHTML = html;
    for (const el of template.content.querySelectorAll('*')) for (const attr of [...el.attributes]) if (/^on/i.test(attr.name)) el.removeAttribute(attr.name);
    prepare?.(template.content);
    html = template.innerHTML;
  }
  let frag = purifier ? purifier.sanitize(html, CONFIG) ?? doc.createDocumentFragment() : fallbackSanitize(html, doc);
  for (const f of frag.querySelectorAll('iframe')) {
    const src = f.getAttribute('src') ?? '';
    if (!/^https:\/\//i.test(src)) {
      f.remove();
      continue;
    }
    f.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-popups allow-presentation');
    f.setAttribute('loading', 'lazy');
  }
  for (const i of frag.querySelectorAll('input')) if ((i.getAttribute('type') ?? '').toLowerCase() !== 'checkbox') i.remove();
  for (const a of frag.querySelectorAll('a[target]')) a.setAttribute('rel', 'noopener noreferrer');
  if (frag.ownerDocument !== doc) frag = doc.importNode(frag, true);
  return frag;
}
