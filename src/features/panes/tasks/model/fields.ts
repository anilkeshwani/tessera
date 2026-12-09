/**
 * Reads and writes the inline fields of a Markdown task line in the two widely used plain-text
 * conventions: emoji signifiers (`📅 2026-12-24`, `🔁 every week`, `⏫`) and inline fields
 * (`[due:: 2026-12-24]`). Writers change only the bytes of the one field they touch, so every other
 * character of the line, including the user's spacing and field order, survives a round trip.
 */

export type DateKey = 'due' | 'scheduled' | 'start' | 'created' | 'done' | 'cancelled';
export type FieldKey = DateKey | 'priority' | 'recurrence' | 'id' | 'dependsOn' | 'reminder';
export type FieldFormat = 'emoji' | 'dataview';

export interface FieldToken {
  key: FieldKey;
  /** Raw value: a date, a priority name, the recurrence text, an id list or a reminder. */
  value: string;
  /** The whole token, from its emoji or bracket to its last character. */
  from: number;
  to: number;
  /** The value's span, for in-place replacement. */
  vFrom: number;
  vTo: number;
  /** `reminder` marks the `(@2026-12-24 09:30)` form used by a popular reminder plugin; it is read and edited, never created. */
  format: FieldFormat | 'reminder';
}

export const DATE_KEYS: DateKey[] = ['due', 'scheduled', 'start', 'created', 'done', 'cancelled'];

/** Priority levels, highest first; `none` is what a task without a priority has. */
export const PRIORITIES = ['highest', 'high', 'medium', 'none', 'low', 'lowest'] as const;
export type Priority = (typeof PRIORITIES)[number];
/** Sort weight: larger is more urgent. */
export const PRIORITY_RANK: Record<Priority, number> = { highest: 5, high: 4, medium: 3, none: 2, low: 1, lowest: 0 };

const DATE_EMOJI: Record<string, DateKey> = {
  '\u{1F4C5}': 'due', '\u{1F4C6}': 'due', '\u{1F5D3}': 'due',
  '⏳': 'scheduled', '⌛': 'scheduled',
  '\u{1F6EB}': 'start',
  '➕': 'created',
  '✅': 'done',
  '❌': 'cancelled',
};
const PRIORITY_EMOJI: Record<string, Priority> = { '\u{1F53A}': 'highest', '⏫': 'high', '\u{1F53C}': 'medium', '\u{1F53D}': 'low', '⏬': 'lowest' };
const OTHER_EMOJI: Record<string, FieldKey> = { '\u{1F501}': 'recurrence', '\u{1F194}': 'id', '⛔': 'dependsOn', '⏰': 'reminder' };

/** The emoji Tessera writes for each field. */
export const EMOJI_FOR: Record<Exclude<FieldKey, 'priority'>, string> = {
  due: '\u{1F4C5}', scheduled: '⏳', start: '\u{1F6EB}', created: '➕', done: '✅', cancelled: '❌',
  recurrence: '\u{1F501}', id: '\u{1F194}', dependsOn: '⛔', reminder: '⏰',
};
export const PRIORITY_EMOJI_FOR: Record<Exclude<Priority, 'none'>, string> = { highest: '\u{1F53A}', high: '⏫', medium: '\u{1F53C}', low: '\u{1F53D}', lowest: '⏬' };

/** Inline field names, lowercased, and the key each one sets. The first name is the one Tessera writes. */
const DATAVIEW_KEYS: Record<string, FieldKey> = {
  due: 'due', scheduled: 'scheduled', start: 'start', created: 'created', completion: 'done', cancelled: 'cancelled',
  priority: 'priority', repeat: 'recurrence', id: 'id', dependson: 'dependsOn', reminder: 'reminder',
};
export const DATAVIEW_NAME: Record<FieldKey, string> = {
  due: 'due', scheduled: 'scheduled', start: 'start', created: 'created', done: 'completion', cancelled: 'cancelled',
  priority: 'priority', recurrence: 'repeat', id: 'id', dependsOn: 'dependsOn', reminder: 'reminder',
};

const ALL_EMOJI = [...Object.keys(DATE_EMOJI), ...Object.keys(PRIORITY_EMOJI), ...Object.keys(OTHER_EMOJI)];
const EMOJI_RE = new RegExp(`(${ALL_EMOJI.join('|')})\\uFE0F?`, 'gu');
const DATE_VALUE = /^[ \t]*(\d{4}-\d{2}-\d{2})/;
const REMINDER_VALUE = /^[ \t]*(\d{4}-\d{2}-\d{2}(?:[ T]\d{1,2}:\d{2})?|\d{1,2}:\d{2})/;
// Letters, digits and the punctuation a rule uses; a following emoji, tag, link or block id ends it.
const RECURRENCE_VALUE = /^[ \t]*([A-Za-z0-9][A-Za-z0-9 ,!:/-]*)/;
const ID_VALUE = /^[ \t]*([A-Za-z0-9_-]+)/;
const IDS_VALUE = /^[ \t]*([A-Za-z0-9_-]+(?:[ \t]*,[ \t]*[A-Za-z0-9_-]+)*)/;
const DATAVIEW_RE = /([[(])[ \t]*([A-Za-z]+)[ \t]*::[ \t]*([^\][()]*?)[ \t]*([\])])/g;
const REMINDER_PLUGIN_RE = /\(@(\d{4}-\d{2}-\d{2}(?: \d{1,2}:\d{2})?)\)/g;
const MAX_SCAN = 4000;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const REMINDER_ONLY = /^(?:\d{4}-\d{2}-\d{2}(?:[ T]\d{1,2}:\d{2})?|\d{1,2}:\d{2})$/;

function validValue(key: FieldKey, v: string): boolean {
  if (key === 'priority') return (PRIORITIES as readonly string[]).includes(v.toLowerCase());
  if (key === 'reminder') return REMINDER_ONLY.test(v);
  if (key === 'recurrence') return /^\S/.test(v);
  if (key === 'id') return /^[A-Za-z0-9_-]+$/.test(v);
  if (key === 'dependsOn') return /^[A-Za-z0-9_-]+(?:\s*,\s*[A-Za-z0-9_-]+)*$/.test(v);
  return DATE_ONLY.test(v);
}

/**
 * Blanks out text where a field emoji is part of something else: inline code, wikilinks, Markdown
 * links and images, bare URLs, HTML comments, inline math and tags. Lengths are kept, so offsets
 * into the masked text are offsets into the line. Every pattern is bounded, since lines are user text.
 */
const MASKS = [
  /\[\[[^\]\n]{0,500}\]\]/g,
  /!?\[[^\]\n]{0,500}\]\([^)\n]{0,1000}\)/g,
  /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s<>()]{1,2000}/gi,
  /<!--[\s\S]{0,2000}?-->/g,
  /\$[^$\n]{1,500}\$/g,
  /(?<![^\s(])#[^\s#,;!?()[\]{}"'`]{1,200}/gu,
];

function maskSpans(text: string): string {
  let out = text.includes('`') ? text.replace(/(`+)[^`]*?\1/g, (m) => ' '.repeat(m.length)) : text;
  for (const re of MASKS) out = out.replace(re, (m) => ' '.repeat(m.length));
  return out;
}

/** Every field token in `text`, in position order. Offsets are relative to `text` plus `base`. */
export function readFields(text: string, base = 0): FieldToken[] {
  const out: FieldToken[] = [];
  // Fields sit near the text of a task; a pasted megabyte line is not scanned past this point.
  const scan = maskSpans(text.length > MAX_SCAN ? text.slice(0, MAX_SCAN) : text);
  if (scan.length > 1) {
    EMOJI_RE.lastIndex = 0;
    for (let m = EMOJI_RE.exec(scan); m; m = EMOJI_RE.exec(scan)) {
      const e = m[1];
      const at = m.index, after = at + m[0].length;
      const rest = scan.slice(after, after + 200);
      const date = DATE_EMOJI[e];
      const push = (key: FieldKey, re: RegExp | null, value?: string) => {
        if (!re) {
          out.push({ key, value: value!, from: base + at, to: base + after, vFrom: base + at, vTo: base + after, format: 'emoji' });
          return;
        }
        const v = re.exec(rest);
        if (!v) return;
        let val = v[1];
        if (key === 'recurrence') val = val.replace(/[\s,]+$/, '');
        const vFrom = after + v[0].length - v[1].length;
        out.push({ key, value: val, from: base + at, to: base + vFrom + val.length, vFrom: base + vFrom, vTo: base + vFrom + val.length, format: 'emoji' });
        EMOJI_RE.lastIndex = vFrom + val.length;
      };
      if (date) push(date, DATE_VALUE);
      else if (PRIORITY_EMOJI[e]) push('priority', null, PRIORITY_EMOJI[e]);
      else {
        const key = OTHER_EMOJI[e];
        push(key, key === 'recurrence' ? RECURRENCE_VALUE : key === 'id' ? ID_VALUE : key === 'dependsOn' ? IDS_VALUE : REMINDER_VALUE);
      }
    }
  }
  if (scan.includes('::')) {
    DATAVIEW_RE.lastIndex = 0;
    for (let m = DATAVIEW_RE.exec(scan); m; m = DATAVIEW_RE.exec(scan)) {
      if ((m[1] === '[') !== (m[4] === ']')) continue;
      const key = DATAVIEW_KEYS[m[2].toLowerCase()];
      if (!key || !validValue(key, m[3])) continue;
      const vFrom = m.index + m[0].indexOf('::') + 2 + /^[ \t]*/.exec(m[0].slice(m[0].indexOf('::') + 2))![0].length;
      out.push({ key, value: key === 'priority' ? m[3].toLowerCase() : m[3], from: base + m.index, to: base + m.index + m[0].length, vFrom: base + vFrom, vTo: base + vFrom + m[3].length, format: 'dataview' });
    }
  }
  if (scan.includes('(@')) {
    REMINDER_PLUGIN_RE.lastIndex = 0;
    for (let m = REMINDER_PLUGIN_RE.exec(scan); m; m = REMINDER_PLUGIN_RE.exec(scan)) {
      out.push({ key: 'reminder', value: m[1], from: base + m.index, to: base + m.index + m[0].length, vFrom: base + m.index + 2, vTo: base + m.index + 2 + m[1].length, format: 'reminder' });
    }
  }
  return out.sort((a, b) => a.from - b.from);
}

/** Prefix of a task line up to and including `]`, the status character, and where the body starts. */
const LINE_RE = /^((?:[ \t]*>[ \t]?)*[ \t]*(?:[-*+]|\d+[.)])[ \t]+\[)(.)\]/u;

export interface TaskLine {
  /** Offset of the status character. */
  statusAt: number;
  status: string;
  /** Offset where the text after `] ` starts. */
  bodyFrom: number;
  /** End of the body: before a trailing ` ^block-id` and trailing whitespace. */
  bodyTo: number;
  tokens: FieldToken[];
}

export function parseLine(line: string): TaskLine | null {
  const m = LINE_RE.exec(line);
  if (!m) return null;
  const after = m[0].length;
  if (after < line.length && line[after] !== ' ' && line[after] !== '\t') return null;
  let bodyFrom = after;
  while (bodyFrom < line.length && (line[bodyFrom] === ' ' || line[bodyFrom] === '\t')) bodyFrom++;
  const id = /[ \t]\^[A-Za-z0-9-]+[ \t]*$/.exec(line.slice(bodyFrom - 1));
  let bodyTo = id ? bodyFrom - 1 + id.index : line.length;
  while (bodyTo > bodyFrom && (line[bodyTo - 1] === ' ' || line[bodyTo - 1] === '\t')) bodyTo--;
  return { statusAt: m[1].length, status: m[2], bodyFrom, bodyTo, tokens: readFields(line.slice(bodyFrom, bodyTo), bodyFrom) };
}

export function setStatus(line: string, status: string): string {
  const p = parseLine(line);
  if (!p) return line;
  return line.slice(0, p.statusAt) + status + line.slice(p.statusAt + p.status.length);
}

function emojiToken(key: FieldKey, value: string): string {
  if (key === 'priority') return PRIORITY_EMOJI_FOR[value as Exclude<Priority, 'none'>];
  return `${EMOJI_FOR[key]} ${value}`;
}

function dataviewToken(key: FieldKey, value: string): string {
  return `[${DATAVIEW_NAME[key]}:: ${value}]`;
}

/**
 * Removes the token at `[from, to)` with one side's whitespace: the space after it when more body
 * text follows (the side `setField` adds when inserting before a token), else the space before it.
 */
function cut(line: string, from: number, to: number, bodyFrom: number, bodyTo: number): string {
  let b = to;
  while (b < line.length && (line[b] === ' ' || line[b] === '\t')) b++;
  if (b < bodyTo || from === bodyFrom) return line.slice(0, from) + line.slice(b);
  let a = from;
  while (a > bodyFrom && (line[a - 1] === ' ' || line[a - 1] === '\t')) a--;
  return line.slice(0, a) + line.slice(to);
}

export interface WriteOptions {
  /** Convention for fields the line does not have yet, unless all its fields share another one. Existing fields keep theirs. */
  format?: FieldFormat;
}

/**
 * Sets one field (`null` removes it) and returns the new line. An existing field is edited in its
 * own convention; a new one goes at the end of the body, before a block id. A new emoji reminder
 * goes before the first emoji field, so readers that parse fields from the end of the line still
 * read the standard fields.
 */
export function setField(line: string, key: FieldKey, value: string | null, opts: WriteOptions = {}): string {
  const p = parseLine(line);
  if (!p) return line;
  if (key === 'priority' && value === 'none') value = null;
  const existing = p.tokens.filter((t) => t.key === key);
  if (existing.length) {
    const t = existing[0];
    let out = line;
    // Later duplicates are dropped so the line ends with one value.
    for (const d of existing.slice(1).reverse()) out = cut(out, d.from, d.to, p.bodyFrom, p.bodyTo);
    if (value === null) return cut(out, t.from, t.to, p.bodyFrom, existing.length > 1 ? parseLine(out)!.bodyTo : p.bodyTo);
    if (t.format === 'emoji' && key === 'priority') return out.slice(0, t.from) + emojiToken(key, value) + out.slice(t.to);
    return out.slice(0, t.vFrom) + value + out.slice(t.vTo);
  }
  if (value === null) return line;
  // A line written in one convention stays in it, whatever the setting says.
  const styles = new Set(p.tokens.map((t) => t.format).filter((f) => f !== 'reminder'));
  const format = styles.size === 1 ? ([...styles][0] as FieldFormat) : opts.format ?? 'emoji';
  const token = format === 'dataview' ? dataviewToken(key, value) : emojiToken(key, value);
  let at = p.bodyTo;
  if (key === 'reminder' && format === 'emoji') {
    const first = p.tokens.find((t) => t.format === 'emoji');
    if (first) at = first.from;
  }
  const before = line.slice(0, at);
  const needsSpace = at > 0 && !/[ \t]$/.test(before);
  if (at < p.bodyTo) {
    // Inserting before another token: the token takes the gap and adds one space after itself.
    return before + (needsSpace ? ' ' : '') + token + ' ' + line.slice(at);
  }
  return before + (needsSpace ? ' ' : '') + token + line.slice(at);
}

/** Sets several fields in order. */
export function setFields(line: string, values: Partial<Record<FieldKey, string | null>>, opts: WriteOptions = {}): string {
  let out = line;
  for (const [k, v] of Object.entries(values) as [FieldKey, string | null][]) if (v !== undefined) out = setField(out, k, v, opts);
  return out;
}

/** Field values of a parsed line, first token of each key winning. */
export function fieldValues(tokens: FieldToken[]): Partial<Record<FieldKey, string>> {
  const out: Partial<Record<FieldKey, string>> = {};
  for (const t of tokens) if (out[t.key] === undefined) out[t.key] = t.value;
  return out;
}

/**
 * The task text without fields, block id and extra spaces, for display. Wikilinks keep their
 * display text and Markdown links their label.
 */
export function describe(text: string, tokens: FieldToken[], base = 0): string {
  let out = '';
  let at = 0;
  for (const t of tokens) {
    const from = t.from - base;
    if (from < at) continue;
    out += text.slice(at, from);
    at = t.to - base;
  }
  out += text.slice(at, MAX_SCAN);
  return out.slice(0, MAX_SCAN)
    .replace(/\s\^[A-Za-z0-9-]+\s*$/, '')
    .replace(/!?\[\[([^\]|\n]{0,300})\|([^\]\n]{0,300})\]\]/g, '$2')
    .replace(/!?\[\[([^\]\n]{0,300})\]\]/g, (_m, t: string) => t.replace(/#\^?/, ' > '))
    .replace(/\[([^\]\n]{0,300})\]\([^)\n]{0,600}\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}
