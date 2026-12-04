/** How much of a note to scan for its first heading. */
export const TITLE_SCAN_CHARS = 4096;

function norm(s: string): string {
  return s.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * True when the first block of the note (after frontmatter and blank lines) is an h1 whose text
 * equals `title`, the file name without extension. The inline title then hides, so the name is
 * not printed twice. Live preview and reading view both call this, so they always agree.
 */
export function firstHeadingRepeatsTitle(text: string, title: string): boolean {
  if (!title) return false;
  const lines = text.slice(0, TITLE_SCAN_CHARS).split(/\r?\n/);
  let i = 0;
  if (lines[0]?.trimEnd() === '---') {
    let close = -1;
    for (let k = 1; k < lines.length; k++) {
      const t = lines[k].trimEnd();
      if (t === '---' || t === '...') {
        close = k;
        break;
      }
    }
    if (close < 0) return false;
    i = close + 1;
  }
  while (i < lines.length && !lines[i].trim()) i++;
  const m = /^ {0,3}#[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/.exec(lines[i] ?? '');
  if (!m) return false;
  return norm(m[1]) === norm(title);
}
