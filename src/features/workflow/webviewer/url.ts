/**
 * Turns user input into a safe http or https URL, or null. Bare hosts get "https://", and text
 * with spaces becomes a web search. Any other scheme (javascript:, data:, file:) is refused.
 */
export function parseHttpUrl(input: string): string | null {
  const text = input.trim();
  if (!text) return null;
  let candidate = text;
  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(text);
  const hostPort = /^[^/\s:]+:\d+(?:[/?#]|$)/.test(text);
  if (!hasScheme || hostPort) {
    if (/\s/.test(text) || (!text.includes('.') && !hostPort && !/^localhost\b/i.test(text))) {
      return `https://duckduckgo.com/?q=${encodeURIComponent(text)}`;
    }
    candidate = `https://${text}`;
  }
  if (/\s/.test(candidate)) return null;
  try {
    const url = new URL(candidate);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (!url.hostname) return null;
    return url.href;
  } catch {
    return null;
  }
}

/** True when `href` is an http or https URL. For values that come from stored state. */
export function isHttpUrl(href: unknown): href is string {
  if (typeof href !== 'string') return false;
  try {
    const p = new URL(href).protocol;
    return p === 'http:' || p === 'https:';
  } catch {
    return false;
  }
}
