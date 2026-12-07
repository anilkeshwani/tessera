/**
 * Zoom factor for a key the window-level dispatcher left alone. The zoom commands bind US-layout
 * codes; this follows the typed character on other layouts and the numpad. The dispatcher runs
 * first and prevents default when it zooms, so a US press zooms once.
 */
export function typedZoomFactor(e: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'defaultPrevented'>): number | null {
  if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return null;
  if (e.key === '+' || e.key === '=') return 1.25;
  if (e.key === '-') return 0.8;
  return null;
}
