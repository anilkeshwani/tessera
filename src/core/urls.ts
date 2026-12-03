/** True for the only URL schemes a note may send to the browser or operating system. */
export function isSafeExternalUrl(raw: string): boolean {
  try {
    const p = new URL(raw.trim()).protocol;
    return p === 'http:' || p === 'https:' || p === 'mailto:';
  } catch {
    return false;
  }
}

/** Opens an http, https or mailto URL in a new browsing context. Returns false and does nothing for any other scheme. */
export function openExternalUrl(raw: string, win: Window = window): boolean {
  const url = raw.trim().startsWith('//') ? `https:${raw.trim()}` : raw.trim();
  if (!isSafeExternalUrl(url)) return false;
  win.open(url, '_blank', 'noopener,noreferrer');
  return true;
}
