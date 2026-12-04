import type { Needle, Occurrence } from './pattern';

/**
 * Expands a regex replacement template the way `String.prototype.replace` does: "$$", "$&", "$`",
 * "$'", "$1" to "$99" and "$<name>". It works from the hit found in the whole note, so anchors,
 * word boundaries and lookarounds see the same context they matched in.
 */
export function expandTemplate(template: string, input: string, o: Occurrence): string {
  if (!template.includes('$')) return template;
  const matched = input.slice(o.start, o.end);
  const groups = o.groups ?? [];
  const m = groups.length;
  let out = '';
  let i = 0;
  while (i < template.length) {
    const c = template[i];
    if (c !== '$' || i + 1 >= template.length) {
      out += c;
      i++;
      continue;
    }
    const n = template[i + 1];
    if (n === '$') {
      out += '$';
      i += 2;
    } else if (n === '&') {
      out += matched;
      i += 2;
    } else if (n === '`') {
      out += input.slice(0, o.start);
      i += 2;
    } else if (n === "'") {
      out += input.slice(o.end);
      i += 2;
    } else if (n >= '0' && n <= '9') {
      const two = template[i + 2];
      const nn = two !== undefined && two >= '0' && two <= '9' ? Number(n + two) : -1;
      if (nn >= 1 && nn <= m) {
        out += groups[nn - 1] ?? '';
        i += 3;
      } else if (Number(n) >= 1 && Number(n) <= m) {
        out += groups[Number(n) - 1] ?? '';
        i += 2;
      } else {
        out += '$';
        i++;
      }
    } else if (n === '<' && o.named) {
      const close = template.indexOf('>', i + 2);
      if (close < 0) {
        out += '$<';
        i += 2;
      } else {
        out += o.named[template.slice(i + 2, close)] ?? '';
        i = close + 1;
      }
    } else {
      out += '$';
      i++;
    }
  }
  return out;
}

/**
 * The replacement in the case of the text it replaces: an all-capitals hit of two or more letters
 * gives capitals, otherwise the first letter follows the hit's first letter and the rest stays as typed.
 */
export function matchCase(hit: string, replacement: string): string {
  if (!replacement) return replacement;
  const letters = hit.replace(/[^\p{L}]/gu, '');
  if (!letters) return replacement;
  const upper = letters.toUpperCase();
  const lower = letters.toLowerCase();
  if (upper === lower) return replacement;
  if (letters.length > 1 && letters === upper) return replacement.toUpperCase();
  const first = [...letters][0];
  const r = [...replacement];
  const k = r.findIndex((ch) => ch.toUpperCase() !== ch.toLowerCase());
  if (k < 0) return replacement;
  if (first === first.toUpperCase() && first !== first.toLowerCase()) r[k] = r[k].toUpperCase();
  else if (first === first.toLowerCase() && first !== first.toUpperCase()) r[k] = r[k].toLowerCase();
  return r.join('');
}

export interface ReplaceOptions {
  /** As typed in the Replace field. Regex queries expand "$1", "$&" and "$<name>"; words and phrases insert it literally. */
  template: string;
  preserveCase: boolean;
}

/** The text that replaces hit `o` of `needle` in `input`. */
export function replacementFor(needle: Needle, input: string, o: Occurrence, opts: ReplaceOptions): string {
  const r = needle.kind === 'regex' ? expandTemplate(opts.template, input, o) : opts.template;
  return opts.preserveCase ? matchCase(input.slice(o.start, o.end), r) : r;
}
