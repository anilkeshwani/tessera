/** True for the only URL schemes a note may send to the browser or operating system. */
export function isSafeExternalUrl(raw: string): boolean {
  try {
    const p = new URL(raw.trim()).protocol;
    return p === 'http:' || p === 'https:' || p === 'mailto:';
  } catch {
    return false;
  }
}

/**
 * Opens an http, https or mailto URL in a new browsing context, and hands `tessera://` and
 * `obsidian://` links to the app. Returns false and does nothing for any other scheme.
 */
export function openExternalUrl(raw: string, win: Window = window): boolean {
  if (/^(?:tessera|obsidian):\/\//i.test(raw.trim())) {
    // App links stay in the app; the uri feature checks the vault and every parameter.
    win.dispatchEvent(new CustomEvent('tessera:open-uri', { detail: { url: raw.trim() } }));
    return true;
  }
  const url = raw.trim().startsWith('//') ? `https:${raw.trim()}` : raw.trim();
  if (!isSafeExternalUrl(url)) return false;
  win.open(url, '_blank', 'noopener,noreferrer');
  return true;
}
