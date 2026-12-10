/**
 * Second pass over label HTML after the engine's own DOMPurify pass, and the rules for links a
 * diagram may follow. Labels come from untrusted files, so this pass removes anything that could
 * run code, load a resource from the network or submit a form, even if the engine's sanitizer
 * configuration changes in a later release. The fast path skips labels with nothing suspicious.
 */

const SUSPICIOUS = /<\s*\/?\s*(script|iframe|frame|object|embed|form|link|meta|base|style|svg|math|audio|video|source|track|input|button|textarea|select)\b|\son[a-z]+\s*=|javascript:|vbscript:|data:(?!image\/(?:png|jpe?g|gif|webp|bmp)[;,])|(?:src|href|srcset|xlink:href|action|formaction|background|poster)\s*=\s*["']?\s*(?:https?:)?\/\/|url\s*\(/i;

const DROP_TAGS = new Set(['SCRIPT', 'IFRAME', 'FRAME', 'OBJECT', 'EMBED', 'FORM', 'LINK', 'META', 'BASE', 'STYLE', 'AUDIO', 'VIDEO', 'SOURCE', 'TRACK', 'INPUT', 'BUTTON', 'TEXTAREA', 'SELECT', 'MATH', 'SVG']);
const URL_ATTRS = new Set(['src', 'href', 'srcset', 'xlink:href', 'action', 'formaction', 'background', 'poster', 'data', 'ping', 'cite', 'longdesc']);

/** True for a URL a label may reference inline: same-document anchors and raster data images. */
function inlineUrlAllowed(value: string): boolean {
  const v = value.trim().toLowerCase();
  if (v.startsWith('#')) return true;
  return /^data:image\/(png|jpe?g|gif|webp|bmp)[;,]/.test(v);
}

export function sanitizeLabelHtml(html: string): string {
  if (typeof html !== 'string' || !SUSPICIOUS.test(html)) return html;
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  const walk = (el: Element) => {
    for (const child of Array.from(el.children)) {
      if (DROP_TAGS.has(child.tagName.toUpperCase())) {
        child.remove();
        continue;
      }
      for (const attr of Array.from(child.attributes)) {
        const name = attr.name.toLowerCase();
        if (name.startsWith('on')) child.removeAttribute(attr.name);
        else if (URL_ATTRS.has(name)) {
          // Links in labels stay as text the app can follow; their targets are checked on click.
          if (name === 'href' && child.tagName === 'A' && safeLink(attr.value)) continue;
          if (!inlineUrlAllowed(attr.value)) child.removeAttribute(attr.name);
        } else if (name === 'style' && /url\s*\(|expression\s*\(|@import/i.test(attr.value)) {
          child.setAttribute('style', attr.value.replace(/url\s*\([^)]*\)|expression\s*\([^)]*\)|@import[^;]*/gi, 'none'));
        }
      }
      walk(child);
    }
  };
  walk(doc.body);
  return doc.body.innerHTML;
}

/**
 * The link a click may follow, or null. Web and mail links, wikilinks, Tessera and Obsidian URIs
 * and the engine's own page links pass; script, data, file and blob URLs never do.
 */
export function safeLink(href: string | null | undefined): string | null {
  if (typeof href !== 'string') return null;
  const v = href.trim();
  if (!v) return null;
  if (/^\[\[[^\]\n]+\]\]$/.test(v)) return v;
  if (/^data:page\/id,/i.test(v) || /^data:action\/json,/i.test(v)) return v;
  let url: URL;
  try {
    url = new URL(v);
  } catch {
    // A bare relative path names a vault file, the way draw.io links to files beside the diagram.
    return /^[^:]+$/.test(v) && !v.startsWith('//') ? v : null;
  }
  return ['http:', 'https:', 'mailto:', 'tessera:', 'obsidian:'].includes(url.protocol) ? v : null;
}
