import { normalizeForSpeech } from './normalize';
import type { SpokenUnit } from './types';

/**
 * The last step before text reaches an engine. Neural engines read stray marks aloud or derail on
 * them: Qwen3 laughed or babbled on list bullets and unpunctuated headings, and Kokoro spelled
 * characters outside its dictionary as "letter 1ec5". So no engine receives bullets, heading or
 * quote marks, Markdown leftovers, emoji or symbols outside a small set. Engines that speak only
 * Latin script (`EngineInfo.latinOnly`) also get no letters outside Latin-1; others keep every script.
 */

/** Latin letters that do not decompose into a base letter plus accents. */
const FOLD: Record<string, string> = {
  'ł': 'l', 'Ł': 'L', 'đ': 'd', 'Đ': 'D', 'ı': 'i', 'œ': 'oe', 'Œ': 'Oe', 'ŋ': 'ng', 'Ŋ': 'Ng', 'ħ': 'h', 'Ħ': 'H',
  'ſ': 's', 'ŀ': 'l', 'Ŀ': 'L', 'ĳ': 'ij', 'Ĳ': 'IJ', 'ƒ': 'f', 'ɑ': 'a', 'ə': 'e', 'Ə': 'E',
};

const PUNCT_MAP: [RegExp, string][] = [
  [/[‘’‚‛′´]/g, "'"],
  [/[“”„‟″«»]/g, '"'],
  [/…/g, '...'],
  // A dash between words is a pause.
  [/\s*[‒–—―⸺⸻]+\s*/g, ', '],
  [/\s+-{1,3}\s+/g, ', '],
  [/[  -   　]/g, ' '],
];

const BULLET = /^[^\S\n]*(?:(?:[-*+•‣⁃∙▪▫●○◦■□▶►➢➤→✓✔✗✘☐☑☒·]|#{1,6}|>+)(?:[^\S\n]+|$))+/gm;
const INVISIBLE = /[\u0000-\u0008\u000B-\u000C\u000E-\u001F\u007F-\u009F\u00AD\u200B-\u200F\u2028-\u202E\u2060-\u206F\uFE00-\uFE0F\uFEFF]/g;
const EMOJI = /[#*0-9]\uFE0F?\u20E3|\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}/gu;
/** Characters an engine may receive: Latin-1 letters, digits, spaces and plain punctuation. */
const ALLOWED = /[A-Za-z0-9À-ÖØ-öø-ÿ\s.,;:!?'"()\-/&%$€£¥+=@#]/u;

/** Punctuation of other scripts that engines and system voices read as pauses. */
const SCRIPT_PUNCT = /[，。、！？；：「」『』（）《》〈〉【】・،؛؟۔।॥׳״;·]/u;
const ANY_LETTER = /[\p{L}\p{M}\p{N}]/u;
const LATIN_LETTER = /[A-Za-zÀ-ÖØ-öø-ÿ]/;
const OTHER_SCRIPT = /[^\P{L}\p{Script=Latin}]/u;

function keepLetters(text: string): string {
  return Array.from(text, (ch) => (ALLOWED.test(ch) || ANY_LETTER.test(ch) || SCRIPT_PUNCT.test(ch) ? ch : ' ')).join('');
}

function foldLetters(text: string): string {
  // Fold accents across words such as Łódź when a letter falls outside Latin-1.
  const folded = text.replace(/\p{Script=Latin}+/gu, (word) =>
    /[^\u0000-\u00FF]/u.test(word) ? word.normalize('NFD').replace(/\p{M}/gu, '') : word,
  );
  return Array.from(folded, (ch) => FOLD[ch] ?? (ALLOWED.test(ch) ? ch : ' ')).join('');
}

export function sanitizeForEngine(text: string, opts: { latinOnly?: boolean } = {}): string {
  let t = text.normalize('NFC').replace(/\r\n?|[\u2028\u2029]/g, '\n').replace(EMOJI, ' ').replace(INVISIBLE, '').replace(BULLET, '');
  for (const [re, rep] of PUNCT_MAP) t = t.replace(re, rep);
  // Markdown leftovers: emphasis, code and highlight marks, link and embed brackets, table pipes.
  t = t.replace(/==([^=\n]+)==/g, ' $1 ')
    .replace(/\[\[|\]\]|!\[|\]\(|[*_~`|^\\[\]{}<>]+(?=\S|$)|(?<=\S)[*_~`|^\\[\]{}<>]+/g, (m) => (/[|<>]/.test(m) ? ', ' : ' '));
  const otherScript = OTHER_SCRIPT.test(t);
  t = opts.latinOnly ? foldLetters(t) : keepLetters(t);
  // A Latin-only engine handed a sentence in another script would read only its digits and marks.
  if (opts.latinOnly && otherScript && !LATIN_LETTER.test(t)) return '';
  // "#" and "@" survive only next to a word or number, as in "#3" or "@name".
  t = t.replace(/(^|\s)[#@](?=\s|$)/g, '$1');
  t = t
    .replace(/\s+/g, ' ')
    .replace(/\s+([.,;:!?])/g, '$1')
    .replace(/([,;:])(?:\s*[,;:])+/g, '$1')
    .replace(/^[\s,;:.]+/, '')
    .replace(/([!?])[!?]+/g, '$1')
    .replace(/\.{4,}/g, '...')
    .replace(/\(\s*\)/g, '')
    .trim();
  return /[\p{L}\p{N}]/u.test(t) ? t : '';
}


/**
 * The exact text an engine receives for a unit: normalized once (when the engine wants it), then
 * sanitized. Units without an end mark (headings, list items, title lines, "Agenda:") get a period,
 * so models end them as statements; Voxtral repeated and Qwen3 garbled such fragments in the lab.
 */
export function speechText(unit: Pick<SpokenUnit, 'speech' | 'kind'>, normalize: boolean, latinOnly = false): string {
  let t = sanitizeForEngine(normalize ? normalizeForSpeech(unit.speech) : unit.speech, { latinOnly });
  if (t && !/[.!?。！？؟۔।]["')」』]?$/u.test(t)) t = `${t.replace(/[,;:]$/, '')}.`;
  return t;
}
