/** Text with "\n" line breaks, the form in which edits and diffs are compared. */
export const unixLines = (s: string) => s.replace(/\r\n/g, '\n');

/** The lines a unified diff adds. Its "+++" header stays in as harmless text, because an added line can look like one. */
export const addedLines = (diff: string) =>
  unixLines(diff)
    .split('\n')
    .filter((l) => l.startsWith('+'))
    .map((l) => l.slice(1))
    .join('\n');

/** Line comparisons `applyDiff` makes before it gives up, because repeated lines can take quadratic time. */
const MAX_COMPARISONS = 5_000_000;

/**
 * The text after a unified diff, or null when its hunks do not fit `current` in exactly one way. A hunk
 * whose old lines stand in several places counts as such, whatever line it names.
 */
export function applyDiff(diff: string, current: string): string | null {
  const before = unixLines(current).split('\n');
  const lines = unixLines(diff).replace(/\n$/, '').split('\n');
  const out: string[] = [];
  let done = 0;
  let hunks = 0;
  /** End of the last range of old lines that a hunk names. */
  let named = 0;
  /** A hunk fits only on other lines than it names. */
  let shifted = false;
  /** A hunk has nothing but its line number to place it. */
  let blind = false;
  let comparisons = 0;
  for (let i = 0; i < lines.length; ) {
    const head = /^@@(?: -(\d+)(?:,(\d+))? \+\d+(?:,(\d+))? @@)?/.exec(lines[i++]);
    // The file names before the first hunk. After it, the counts of the hunk were wrong.
    if (!head) {
      if (hunks) return null;
      continue;
    }
    hunks++;
    const numbered = head[1] !== undefined;
    let [olds, news] = numbered ? [Number(head[2] ?? 1), Number(head[3] ?? 1)] : [Infinity, Infinity];
    const old: string[] = [];
    const fresh: string[] = [];
    while (i < lines.length && (olds > 0 || news > 0 || lines[i].startsWith('\\')) && (numbered || !lines[i].startsWith('@@'))) {
      const line = lines[i++];
      const sign = line[0] ?? ' ';
      if (sign === '\\') continue;
      if (!' +-'.includes(sign)) return null;
      if (sign !== '+') {
        old.push(line.slice(1));
        olds--;
      }
      if (sign !== '-') {
        fresh.push(line.slice(1));
        news--;
      }
    }
    if (numbered && (olds || news)) return null;
    // A hunk without old lines names the line it goes after.
    let at = numbered ? Number(head[1]) - (old.length ? 1 : 0) : -1;
    if (numbered) {
      if (at < named) return null;
      named = at + old.length;
    }
    if (old.length) {
      const found: number[] = [];
      for (let n = 0; n + old.length <= before.length && found.length < 2; n++) {
        let same = 0;
        while (same < old.length && before[n + same] === old[same]) same++;
        if ((comparisons += same + 1) > MAX_COMPARISONS) return null;
        if (same === old.length) found.push(n);
      }
      if (found.length !== 1) return null;
      shifted ||= numbered && found[0] !== at;
      [at] = found;
    } else blind = true;
    if (at < done || at > before.length || (shifted && blind)) return null;
    // One by one, because a long list of arguments overflows the stack.
    for (; done < at; done++) out.push(before[done]);
    for (const l of fresh) out.push(l);
    done += old.length;
  }
  if (!hunks) return null;
  for (; done < before.length; done++) out.push(before[done]);
  return out.join('\n');
}
