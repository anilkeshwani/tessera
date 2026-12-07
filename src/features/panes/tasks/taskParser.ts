export type TaskDateKind = 'due' | 'scheduled' | 'start' | 'done';

export interface TaskItem {
  /** Zero-based line number in the file. */
  line: number;
  indent: number;
  /** The character between the brackets: ' ', 'x', 'X', '/', '-' and so on. */
  status: string;
  done: boolean;
  text: string;
  heading: string | null;
  /** Line of the enclosing task list item, when this task is nested under one. */
  parentLine: number | null;
  dates: Partial<Record<TaskDateKind, string>>;
}

const TASK_RE = /^(?:[ \t]*>[ \t]?)*([ \t]*)(?:[-*+]|\d+[.)])[ \t]+\[(.)\][ \t]+(.*)$/;
const FENCE_RE = /^[ \t]{0,3}(`{3,}|~{3,})/;
const HEADING_RE = /^#{1,6}[ \t]+(.*?)[ \t#]*$/;
const EMOJI_DATES: Array<[string, TaskDateKind]> = [
  ['\u{1F4C5}', 'due'],
  ['⏳', 'scheduled'],
  ['\u{1F6EB}', 'start'],
  ['✅', 'done'],
];
const FIELD_KEYS: Record<string, TaskDateKind> = {
  due: 'due',
  scheduled: 'scheduled',
  start: 'start',
  completion: 'done',
  done: 'done',
};
const DONE_STATUSES = new Set(['x', 'X', '-']);

/** True for a real calendar date written as YYYY-MM-DD. */
export function isValidDate(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const y = +m[1], mo = +m[2], d = +m[3];
  if (mo < 1 || mo > 12 || d < 1) return false;
  return d <= new Date(Date.UTC(y, mo, 0)).getUTCDate();
}

export function parseTaskDates(text: string): Partial<Record<TaskDateKind, string>> {
  const dates: Partial<Record<TaskDateKind, string>> = {};
  for (const [emoji, kind] of EMOJI_DATES) {
    const re = new RegExp(`${emoji}\\uFE0F?\\s*(\\d{4}-\\d{2}-\\d{2})`, 'u');
    const m = re.exec(text);
    if (m && isValidDate(m[1]) && !dates[kind]) dates[kind] = m[1];
  }
  const fieldRe = /[[(]\s*([A-Za-z]+)\s*::\s*(\d{4}-\d{2}-\d{2})\s*[\])]/g;
  for (const m of text.matchAll(fieldRe)) {
    const kind = FIELD_KEYS[m[1].toLowerCase()];
    if (kind && !dates[kind] && isValidDate(m[2])) dates[kind] = m[2];
  }
  return dates;
}

/** Task text without date markers (emoji dates and `[due:: …]` style fields), for display. */
export function displayTaskText(text: string): string {
  return text
    .replace(/(?:\u{1F4C5}|⏳|\u{1F6EB}|✅)\uFE0F?\s*\d{4}-\d{2}-\d{2}/gu, '')
    .replace(/[[(]\s*(?:due|scheduled|start|completion|done)\s*::\s*[^\])]*[\])]/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseTaskLine(lineText: string): { indent: number; status: string; text: string } | null {
  const m = TASK_RE.exec(lineText);
  if (!m) return null;
  return { indent: m[1].replace(/\t/g, '    ').length, status: m[2], text: m[3] };
}

/** Every task list item outside fenced code blocks, in file order. */
export function parseTasks(source: string): TaskItem[] {
  const lines = source.split(/\r?\n/);
  const tasks: TaskItem[] = [];
  const stack: Array<{ indent: number; line: number }> = [];
  let fence: string | null = null;
  let heading: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const f = FENCE_RE.exec(l);
    if (fence) {
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length) fence = null;
      continue;
    }
    if (f) { fence = f[1]; continue; }
    const h = HEADING_RE.exec(l);
    if (h) { heading = h[1]; stack.length = 0; continue; }
    const t = parseTaskLine(l);
    if (!t) {
      if (l.trim() === '') continue;
      if (!/^[ \t]/.test(l) && !/^[-*+]|^\d+[.)]/.test(l)) stack.length = 0;
      continue;
    }
    while (stack.length && stack[stack.length - 1].indent >= t.indent) stack.pop();
    tasks.push({
      line: i,
      indent: t.indent,
      status: t.status,
      done: DONE_STATUSES.has(t.status),
      text: t.text,
      heading,
      parentLine: stack.length ? stack[stack.length - 1].line : null,
      dates: parseTaskDates(t.text),
    });
    stack.push({ indent: t.indent, line: i });
  }
  return tasks;
}

/** Calendar day (YYYY-MM-DD) of `now` in `timeZone`, or in the local zone when omitted. */
export function dayKey(now: Date, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

function dayNumber(key: string): number {
  const [y, m, d] = key.split('-').map(Number);
  return Date.UTC(y, m - 1, d) / 86_400_000;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Short label for a due date relative to `today`: "Today", "Tomorrow", "3d ago", a weekday within a week, else "Nov 27". */
export function relativeDueLabel(due: string, today: string): string {
  const diff = dayNumber(due) - dayNumber(today);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  if (diff === -1) return 'Yesterday';
  if (diff < 0) return `${-diff}d ago`;
  if (diff < 7) return WEEKDAYS[new Date(dayNumber(due) * 86_400_000).getUTCDay()];
  const [y, m, d] = due.split('-').map(Number);
  const month = new Date(Date.UTC(y, m - 1, d)).toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
  return y === +today.slice(0, 4) ? `${month} ${d}` : `${month} ${d}, ${y}`;
}

export type TaskBucket = 'overdue' | 'today' | 'upcoming' | 'later' | 'nodate' | 'done';

/** Upcoming covers the next seven days after today. */
export function bucketTask(task: Pick<TaskItem, 'done' | 'dates'>, today: string): TaskBucket {
  if (task.done) return 'done';
  const due = task.dates.due ?? task.dates.scheduled;
  if (!due) return 'nodate';
  const diff = dayNumber(due) - dayNumber(today);
  if (diff < 0) return 'overdue';
  if (diff === 0) return 'today';
  return diff <= 7 ? 'upcoming' : 'later';
}

/** Flip the task on this line; stamps or removes a done date when `doneDate` is given. */
export function toggleTaskLine(lineText: string, doneDate?: string): string {
  const m = /^((?:[ \t]*>[ \t]?)*[ \t]*(?:[-*+]|\d+[.)])[ \t]+\[)(.)(\].*)$/.exec(lineText);
  if (!m) return lineText;
  const nowDone = !DONE_STATUSES.has(m[2]);
  let rest = m[3];
  if (nowDone && doneDate) rest = `${rest.replace(/\s+$/, '')} ✅ ${doneDate}`;
  if (!nowDone) rest = rest.replace(/\s*✅️?\s*\d{4}-\d{2}-\d{2}/u, '');
  return `${m[1]}${nowDone ? 'x' : ' '}${rest}`;
}

/** Set or clear the due date on one line, keeping the convention the line already uses. */
export function setTaskDue(lineText: string, date: string | null): string {
  const emojiRe = /\s*\u{1F4C5}️?\s*\d{4}-\d{2}-\d{2}/u;
  const fieldRe = /\s*([[(])\s*due\s*::\s*[^\])]*[\])]/i;
  if (emojiRe.test(lineText)) {
    return date ? lineText.replace(emojiRe, ` \u{1F4C5} ${date}`) : lineText.replace(emojiRe, '');
  }
  if (fieldRe.test(lineText)) {
    return date
      ? lineText.replace(fieldRe, (_m, open: string) => (open === '(' ? ` (due:: ${date})` : ` [due:: ${date}]`))
      : lineText.replace(fieldRe, '');
  }
  return date ? `${lineText.replace(/\s+$/, '')} \u{1F4C5} ${date}` : lineText;
}
