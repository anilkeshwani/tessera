import { splitFrontmatter } from '@/core/frontmatterSplit';

/** Splits a note into slides on lines of `---` (preceded by a blank line, so setext underlines stay) outside frontmatter and fenced code. Empty slides are dropped. */
export function splitSlides(text: string): string[] {
  const body = splitFrontmatter(text).body.replace(/\r\n?/g, '\n');
  const slides: string[] = [];
  let current: string[] = [];
  let fence: { ch: string; len: number } | null = null;
  let afterFence = false;
  const flush = () => {
    const s = current.join('\n').trim();
    if (s) slides.push(s);
    current = [];
  };
  for (const line of body.split('\n')) {
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (f) {
      if (!fence) fence = { ch: f[1][0], len: f[1].length };
      else if (f[1][0] === fence.ch && f[1].length >= fence.len && /^ {0,3}[`~]+\s*$/.test(line)) {
        fence = null;
        current.push(line);
        afterFence = true;
        continue;
      }
    } else if (!fence && /^ {0,3}---[ \t]*$/.test(line) && (afterFence || current.length === 0 || current[current.length - 1].trim() === '')) {
      flush();
      afterFence = false;
      continue;
    }
    afterFence = false;
    current.push(line);
  }
  flush();
  return slides;
}
