import { formatDay, localTime, parseClock, parseDay, ymd } from './days';
import { describe, fieldValues, parseLine, readFields, setField, setStatus, type DateKey, type FieldFormat, type FieldToken, type Priority, PRIORITIES } from './fields';
import { nextOccurrence, parseRule, ruleText } from './recurrence';
import { isClosed, statusType, type StatusType } from './status';

/** One task as the views see it. Dates are day numbers (see `days.ts`). */
export interface Task {
  path: string;
  /** Zero-based line in the file. */
  line: number;
  status: string;
  type: StatusType;
  /** The text after `] `, as the index stores it (without a trailing block id). */
  text: string;
  description: string;
  due?: number;
  scheduled?: number;
  start?: number;
  created?: number;
  done?: number;
  cancelled?: number;
  priority: Priority;
  recurrence?: string;
  id?: string;
  dependsOn?: string[];
  /** Raw reminder value: `YYYY-MM-DD HH:MM`, `YYYY-MM-DD` or `HH:MM`. */
  reminder?: string;
  /** Inline tags, lowercased with "#". */
  tags: string[];
  /** Line of the task this one is nested under, when it is nested under a task. */
  parent?: number;
}

const TAG_RE = /(?:^|\s)(#[\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*)/gu;

/** Builds a Task from the indexed text of one task line. */
export function taskFromText(path: string, line: number, status: string, text: string, parent?: number): Task {
  const tokens = readFields(text);
  const v = fieldValues(tokens);
  const t: Task = { path, line, status, type: statusType(status), text, description: describe(text, tokens), priority: 'none', tags: [] };
  for (const k of ['due', 'scheduled', 'start', 'created', 'done', 'cancelled'] as DateKey[]) {
    const d = v[k] !== undefined ? parseDay(v[k]!) : null;
    if (d !== null) t[k] = d;
  }
  if (v.priority && (PRIORITIES as readonly string[]).includes(v.priority)) t.priority = v.priority as Priority;
  if (v.recurrence) t.recurrence = v.recurrence;
  if (v.id) t.id = v.id;
  if (v.dependsOn) t.dependsOn = v.dependsOn.split(/\s*,\s*/);
  if (v.reminder) t.reminder = v.reminder;
  if (text.includes('#')) {
    TAG_RE.lastIndex = 0;
    for (let m = TAG_RE.exec(text); m; m = TAG_RE.exec(text)) t.tags.push(m[1].toLowerCase());
  }
  if (parent !== undefined) t.parent = parent;
  return t;
}

export interface ReminderOptions {
  /** Minutes after midnight for reminders that name a day but no time. */
  defaultTime: number;
  /** Also remind about every open task with a due date, at `defaultTime` on that day. */
  allDue: boolean;
}

/** When the task's reminder fires, as epoch milliseconds in local time, or null. */
export function reminderTime(t: Pick<Task, 'reminder' | 'due' | 'scheduled' | 'type'>, opts: ReminderOptions): number | null {
  if (t.type === 'done' || t.type === 'cancelled') return null;
  const r = t.reminder;
  if (r) {
    const clock = parseClock(r);
    if (clock !== null) {
      const day = t.due ?? t.scheduled;
      return day === undefined ? null : localTime(day, clock);
    }
    const day = parseDay(r.slice(0, 10));
    if (day === null) return null;
    const time = r.length > 10 ? parseClock(r.slice(11)) : opts.defaultTime;
    return time === null ? null : localTime(day, time);
  }
  if (opts.allDue && t.due !== undefined) return localTime(t.due, opts.defaultTime);
  return null;
}

export interface CompleteOptions {
  today: number;
  /** Convention for fields the line does not have. */
  format: FieldFormat;
  /** Write the done date (and cancelled date). */
  stamp: boolean;
  /** With `stamp`, also date lines that carry no field. Undefined counts as true. */
  stampPlain?: boolean;
  /** Where the next occurrence of a repeating task goes. */
  placement: 'above' | 'below';
  /** Move a late repeating task's next date past today instead of keeping the schedule's next slot. */
  skipPast: boolean;
}

export interface StatusResult {
  /** Lines that replace the original line, in order. */
  lines: string[];
  /** Index in `lines` of the line that holds the original task. */
  self: number;
  /** Set when a repeat rule could not be read, so no next occurrence was written. */
  badRule?: string;
}

function value(tokens: FieldToken[], key: string): string | undefined {
  return tokens.find((t) => t.key === key)?.value;
}

/**
 * Moves the task on `line` to `status`. Completing a repeating task writes its next occurrence the
 * way the common plain-text task convention does: a new open copy with every date moved by the same
 * number of days, beside the completed line. Reopening removes the done and cancelled dates.
 */
export function setTaskStatus(line: string, status: string, opts: CompleteOptions): StatusResult {
  const p = parseLine(line);
  if (!p || p.status === status) return { lines: [line], self: 0 };
  const was = statusType(p.status), to = statusType(status);
  // A plain checklist item is not a tracked task, so it gets no date unless the user asked for one.
  if (opts.stamp && opts.stampPlain === false && !p.tokens.length) opts = { ...opts, stamp: false };
  let out = setStatus(line, status);
  if (!isClosed(status)) {
    if (isClosed(p.status)) out = setField(setField(out, 'done', null), 'cancelled', null);
    return { lines: [out], self: 0 };
  }
  if (to === 'cancelled') {
    out = setField(out, 'done', null);
    if (opts.stamp) out = setField(out, 'cancelled', formatDay(opts.today), opts);
    return { lines: [out], self: 0 };
  }
  out = setField(out, 'cancelled', null);
  if (opts.stamp) out = setField(out, 'done', formatDay(opts.today), opts);
  const rec = value(p.tokens, 'recurrence');
  if (!rec || was === 'done') return { lines: [out], self: 0 };
  const rule = parseRule(rec);
  if (!rule) return { lines: [out], self: 0, badRule: rec };
  const next = nextLine(line, p.tokens, rule, opts);
  if (next === null) return { lines: [out], self: 0 };
  return opts.placement === 'above' ? { lines: [next, out], self: 1 } : { lines: [out, next], self: 0 };
}

function nextLine(line: string, tokens: FieldToken[], rule: NonNullable<ReturnType<typeof parseRule>>, opts: CompleteOptions): string | null {
  const dates: Partial<Record<DateKey, number>> = {};
  for (const k of ['due', 'scheduled', 'start'] as const) {
    const v = value(tokens, k);
    const d = v ? parseDay(v) : null;
    if (d !== null) dates[k] = d;
  }
  const base = dates.due ?? dates.scheduled ?? dates.start;
  const ref = rule.whenDone || base === undefined ? opts.today : base;
  let next = nextOccurrence(rule, ref);
  if (next !== null && opts.skipPast && !rule.whenDone && next <= opts.today) {
    const step = !rule.weekdays && (rule.unit === 'day' || rule.unit === 'week') ? rule.interval * (rule.unit === 'week' ? 7 : 1) : 0;
    // Fixed steps jump straight past today; other rules walk a bounded number of occurrences.
    if (step) next += (Math.floor((opts.today - next) / step) + 1) * step;
    for (let guard = 0; next !== null && next <= opts.today && guard < 500; guard++) next = nextOccurrence(rule, next);
    if (next !== null && next <= opts.today) next = nextOccurrence(rule, opts.today);
    if (next !== null && rule.until !== undefined && next > rule.until) next = null;
  }
  if (next === null) return null;
  const delta = next - (base ?? next);
  let out = setStatus(line, ' ');
  // A copied block id would make two blocks with one id.
  out = out.replace(/[ \t]\^[A-Za-z0-9-]+[ \t]*$/, '');
  if (base === undefined) out = setField(out, 'due', formatDay(next), opts);
  for (const k of ['due', 'scheduled', 'start'] as const) {
    if (dates[k] !== undefined) out = setField(out, k, formatDay(dates[k]! + delta));
  }
  out = setField(setField(out, 'done', null), 'cancelled', null);
  // A month or year step that had to clamp (Jan 31 to Feb 28, Feb 29 to Feb 28) writes the day it
  // came from into the rule, so later steps return to the 31st or to Feb 29.
  if (base !== undefined && !rule.whenDone && !rule.nth && rule.monthDay === undefined && (rule.unit === 'month' || rule.unit === 'year')) {
    const from = ymd(base), to = ymd(next);
    if (to.d < from.d) out = setField(out, 'recurrence', ruleText({ ...rule, monthDay: from.d, month: rule.unit === 'year' ? from.m : rule.month }));
  }
  if (value(tokens, 'created') !== undefined) out = setField(out, 'created', formatDay(opts.today));
  const rem = value(tokens, 'reminder');
  if (rem && rem.length >= 10) {
    const d = parseDay(rem.slice(0, 10));
    if (d !== null) out = setField(out, 'reminder', formatDay(d + delta) + rem.slice(10));
  }
  return out;
}
