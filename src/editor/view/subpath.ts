/**
 * Offset of the heading or block named by a subpath ("#Heading", "#H1#H2", "#^id") in Markdown
 * text, or null. Heading paths match each component in order; comparison ignores case and spacing.
 */
export function findSubpathOffset(text: string, subpath: string): number | null {
  const parts = subpath.replace(/^#/, '').split('#').filter(Boolean);
  if (!parts.length) return null;
  if (parts[0].startsWith('^')) {
    const id = parts[0].slice(1);
    const re = new RegExp(`(?:^|\\s)\\^${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'm');
    const m = re.exec(text);
    if (!m) return null;
    return text.lastIndexOf('\n', m.index) + 1;
  }
  const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
  let want = 0;
  let offset = 0;
  let inFence = false;
  let result: number | null = null;
  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    const m = !inFence && /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (m && norm(m[2]) === norm(parts[want])) {
      want++;
      if (want === parts.length) {
        result = offset;
        break;
      }
    }
    offset += line.length + 1;
  }
  return result;
}
