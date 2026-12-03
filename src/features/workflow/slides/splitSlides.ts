import { splitFrontmatter } from '@/core/frontmatter';

/** Splits a note into slides on lines of `---` outside frontmatter and fenced code. Empty slides are dropped. */
export function splitSlides(text: string): string[] {
  const body = splitFrontmatter(text).body.replace(/\r\n?/g, '\n');
  const slides: string[] = [];
  let current: string[] = [];
  let fence: { ch: string; len: number } | null = null;
  const flush = () => {
    const s = current.join('\n').trim();
    if (s) slides.push(s);
    current = [];
  };
  for (const line of body.split('\n')) {
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (f) {
      if (!fence) fence = { ch: f[1][0], len: f[1].length };
      else if (f[1][0] === fence.ch && f[1].length >= fence.len && /^ {0,3}[`~]+\s*$/.test(line)) fence = null;
    } else if (!fence && /^ {0,3}---[ \t]*$/.test(line)) {
      flush();
      continue;
    }
    current.push(line);
  }
  flush();
  return slides;
}
