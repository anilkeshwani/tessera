const MAX_SENTENCE = 400;
const ABBREVIATION = /(?:^|[^\p{L}\p{N}_])(?:dr|mr|mrs|ms|prof|sr|jr|st|e\.g|i\.e|vs|approx|inc|ltd|corp|co|no|fig|eq|pp?|jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec|u\.s|u\.k|a\.m|p\.m)\.$/iu;
// After "a.m." or "p.m." a capitalized word is usually a day or a name; these words start a sentence.
const MERIDIEM = /[ap]\.m\.$/i;
const STARTER = /^(?:he|she|it|they|we|i|you|the|a|an|this|that|these|those|then|but|and|so|after|before|later|when|there|his|her|their|our|my|no|nobody|everyone|by|in|on|at|if)\b/i;
const INITIAL = /(?:^|[^\p{L}\p{N}_])\p{Lu}\.$/u;
const NEXT_SENTENCE = /[\p{Lu}\p{N}"'“‘([{]/u;
const QUOTE_END: Readonly<Record<string, string>> = { '"': '"', "'": "'", '“': '”', '‘': '’' };

type Range = { from: number; to: number };

function skipSpace(text: string, from: number): number {
  while (from < text.length && /\s/.test(text[from])) from++;
  return from;
}

function appendRanges(ranges: Range[], text: string, from: number, to: number): void {
  while (to > from && /\s/.test(text[to - 1])) to--;
  while (to - from > MAX_SENTENCE) {
    const limit = from + MAX_SENTENCE;
    let end = limit;
    while (end > from && !(/[;:,]/.test(text[end - 1]) && /\s/.test(text[end]))) end--;
    if (end === from) {
      end = limit;
      while (end > from && !/\s/.test(text[end])) end--;
      if (end === from) {
        end = limit;
        if (/[\uDC00-\uDFFF]/.test(text[end])) end--;
      }
    }
    const next = skipSpace(text, end);
    while (end > from && /\s/.test(text[end - 1])) end--;
    ranges.push({ from, to: end });
    from = next;
  }
  if (from < to) ranges.push({ from, to });
}

export function splitSentences(text: string): Range[] {
  const ranges: Range[] = [];
  const quotes: string[] = [];
  let from = skipSpace(text, 0);

  for (let i = from; i < text.length; i++) {
    const char = text[i];
    const isApostrophe = /['’]/.test(char) && /[\p{L}\p{N}]/u.test(text[i - 1] ?? '') &&
      /[\p{L}\p{N}]/u.test(text[i + 1] ?? '');
    if (!isApostrophe && quotes.at(-1) === char) {
      quotes.pop();
    } else if (QUOTE_END[char] && (i === from || /[\s([{]/.test(text[i - 1]))) {
      quotes.push(QUOTE_END[char]);
    }
    if (!/[.!?\u2026]/.test(char)) continue;

    let punctuationEnd = i + 1;
    while (/[.!?\u2026]/.test(text[punctuationEnd] ?? '')) punctuationEnd++;
    const singlePeriod = char === '.' && punctuationEnd === i + 1;
    let end = punctuationEnd;
    while (/["'”’)]/.test(text[end] ?? '')) {
      if (quotes.at(-1) === text[end]) quotes.pop();
      end++;
    }
    i = end - 1;
    if (end === text.length || quotes.length > 0 || !/\s/.test(text[end])) continue;

    const next = skipSpace(text, end);
    if (next === text.length) break;
    const nextChar = String.fromCodePoint(text.codePointAt(next)!);
    if (!NEXT_SENTENCE.test(nextChar)) continue;
    if (singlePeriod) {
      const suffix = text.slice(Math.max(from, punctuationEnd - 12), punctuationEnd);
      const starts = MERIDIEM.test(suffix) && STARTER.test(text.slice(next, next + 12));
      if ((ABBREVIATION.test(suffix) && !starts) || (INITIAL.test(suffix) && /\p{Lu}/u.test(nextChar))) continue;
    }

    appendRanges(ranges, text, from, end);
    from = next;
    i = next - 1;
  }
  appendRanges(ranges, text, from, text.length);
  return ranges;
}
