/** Bytes for the macOS line-editing keys that terminal apps translate, or null to leave the key to xterm. */
export function macLineKey(e: Pick<KeyboardEvent, 'key' | 'metaKey' | 'altKey' | 'ctrlKey' | 'shiftKey'>): string | null {
  if (e.ctrlKey || e.shiftKey) return null;
  if (e.metaKey && !e.altKey) {
    if (e.key === 'ArrowLeft') return '\x01';
    if (e.key === 'ArrowRight') return '\x05';
    if (e.key === 'Backspace') return '\x15';
  }
  if (e.altKey && !e.metaKey) {
    if (e.key === 'ArrowLeft') return '\x1bb';
    if (e.key === 'ArrowRight') return '\x1bf';
  }
  return null;
}
