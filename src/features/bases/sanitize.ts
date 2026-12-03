import DOMPurify from 'dompurify';

/** Sanitizes HTML returned by `html()` with DOMPurify's HTML profile. No scripts, styles, forms or frames. */
export function sanitizeHtml(html: string): string {
  return DOMPurify.sanitize(html, { USE_PROFILES: { html: true }, FORBID_TAGS: ['style', 'form', 'iframe', 'input', 'button', 'textarea', 'select'], FORBID_ATTR: ['style'] });
}
