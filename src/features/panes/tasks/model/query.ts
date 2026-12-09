import { formatDay, parseDay, weekday, weekStart, ymd, MONTH_NAMES } from './days';
import { PRIORITIES, PRIORITY_RANK, type Priority } from './fields';
import { STATUSES, statusName } from './status';
import type { Task } from './task';
import { parseWhen } from './when';

/**
 * The `tasks` block query language: one instruction per line, every filter line must hold, and
 * `OR` joins alternatives within a line. See docs/TASKS.md for the full list.
 */

export type GroupKey = 'due' | 'scheduled' | 'file' | 'folder' | 'tag' | 'priority' | 'status' | 'none';
export type SortKey = 'due' | 'scheduled' | 'start' | 'priority' | 'file' | 'text' | 'status' | 'created' | 'done';

export interface QueryContext {
  today: number;
  /** True when the task depends on an open task. */
  blocked(t: Task): boolean;
}

type Filter = (t: Task, ctx: QueryContext) => boolean;

export interface Query {
  filters: Filter[];
  group: GroupKey;
  sort: { key: SortKey; reverse: boolean }[];
  limit?: number;
  /** Lines that were not understood, one-based. */
  errors: { line: number; text: string }[];
  /** True when a filter mentions done or status, so done tasks are not hidden by default. */
  mentionsDone: boolean;
}

export interface Group {
  key: string;
  title: string;
  tasks: Task[];
  /** The day this group stands for, when grouped by date: dropping a task here moves it to that day. */
  day?: number;
}

const DATE_FIELDS: Record<string, 'due' | 'scheduled' | 'start' | 'created' | 'done'> = {
  due: 'due', scheduled: 'scheduled', starts: 'start', start: 'start', created: 'created', done: 'done', completed: 'done',
};

/** Inclusive day range for a phrase: a single day, or "this week", "next week", "this month". */
function dayRange(phrase: string, today: number): [number, number] | null {
  const p = phrase.trim().toLowerCase();
  if (p === 'this week') return [weekStart(today), weekStart(today) + 6];
  if (p === 'next week') return [weekStart(today) + 7, weekStart(today) + 13];
  if (p === 'last week') return [weekStart(today) - 7, weekStart(today) - 1];
  if (p === 'this month' || p === 'next month' || p === 'last month') {
    const { y, m } = ymd(today);
    const idx = y * 12 + m - 1 + (p === 'next month' ? 1 : p === 'last month' ? -1 : 0);
    const first = parseDay(`${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, '0')}-01`)!;
    const nextFirst = parseDay(`${Math.floor((idx + 1) / 12)}-${String(((idx + 1) % 12) + 1).padStart(2, '0')}-01`)!;
    return [first, nextFirst - 1];
  }
  const n = /^(?:in )?(?:the )?next (\d+) days?$/.exec(p);
  if (n) return [today, today + +n[1]];
  const w = parseWhen(p, today);
  return w ? [w.day, w.day] : null;
}

function dateFilter(field: 'due' | 'scheduled' | 'start' | 'created' | 'done', rest: string, today: number): Filter | null {
  const r = rest.trim().toLowerCase();
  const get = (t: Task) => t[field];
  let m = /^(on or before|on or after|before|after|on|in)\s+(.+)$/.exec(r);
  const op = m ? m[1] : 'on';
  const range = dayRange(m ? m[2] : r, today);
  if (!range) return null;
  const [a, b] = range;
  switch (op) {
    case 'before': return (t) => get(t) !== undefined && get(t)! < a;
    case 'after': return (t) => get(t) !== undefined && get(t)! > b;
    case 'on or before': return (t) => get(t) !== undefined && get(t)! <= b;
    case 'on or after': return (t) => get(t) !== undefined && get(t)! >= a;
    default: return (t) => get(t) !== undefined && get(t)! >= a && get(t)! <= b;
  }
}

function priorityOf(word: string): Priority | null {
  const w = word.trim().toLowerCase();
  return (PRIORITIES as readonly string[]).includes(w) ? (w as Priority) : null;
}

const norm = (s: string) => s.trim().replace(/^["']|["']$/g, '').toLowerCase();
const dirOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');

/** One filter clause, or null when it is not understood. */
function clause(raw: string, today: number): Filter | null {
  const s = raw.trim().replace(/^\((.*)\)$/, '$1').trim();
  const l = s.toLowerCase();
  if (l === 'not done' || l === 'open' || l === 'is open') return (t) => t.type !== 'done' && t.type !== 'cancelled';
  if (l === 'done' || l === 'is done') return (t) => t.type === 'done';
  if (l === 'cancelled' || l === 'is cancelled') return (t) => t.type === 'cancelled';
  if (l === 'in progress' || l === 'is in progress') return (t) => t.type === 'doing';
  if (l === 'overdue' || l === 'is overdue') return (t) => t.type !== 'done' && t.type !== 'cancelled' && t.due !== undefined && t.due < today;
  if (l === 'is recurring' || l === 'recurring') return (t) => !!t.recurrence;
  if (l === 'is not recurring' || l === 'not recurring') return (t) => !t.recurrence;
  if (l === 'is blocked' || l === 'blocked') return (t, c) => c.blocked(t);
  if (l === 'is not blocked' || l === 'not blocked') return (t, c) => !c.blocked(t);
  if (l === 'has reminder') return (t) => !!t.reminder;
  if (l === 'no reminder') return (t) => !t.reminder;
  if (l === 'is subtask' || l === 'is a subtask') return (t) => t.parent !== undefined;
  let m = /^(no|has) (due|scheduled|start|created|done) date$/.exec(l);
  if (m) {
    const f = DATE_FIELDS[m[2]];
    return m[1] === 'has' ? (t) => t[f] !== undefined : (t) => t[f] === undefined;
  }
  if (l === 'no date' || l === 'has no date') return (t) => t.due === undefined && t.scheduled === undefined && t.start === undefined;
  m = /^(due|scheduled|starts|start|created|done|completed)\s+(.+)$/.exec(l);
  if (m) return dateFilter(DATE_FIELDS[m[1]], m[2], today);
  m = /^(path|file|folder|text|description|heading)\s+(includes|does not include|is|is not|starts with)\s+(.+)$/.exec(s);
  if (m) {
    const what = m[1].toLowerCase(), op = m[2].toLowerCase(), v = norm(m[3]);
    const of = (t: Task) => (what === 'text' || what === 'description' ? t.description : what === 'folder' ? dirOf(t.path) : what === 'file' ? t.path.slice(t.path.lastIndexOf('/') + 1).replace(/\.md$/i, '') : t.path).toLowerCase();
    if (what === 'heading') return null;
    if (op === 'includes') return (t) => of(t).includes(v);
    if (op === 'does not include') return (t) => !of(t).includes(v);
    if (op === 'starts with') return (t) => of(t).startsWith(v);
    if (what === 'folder') return op === 'is' ? (t) => of(t) === v || of(t).startsWith(v + '/') : (t) => !(of(t) === v || of(t).startsWith(v + '/'));
    return op === 'is' ? (t) => of(t) === v : (t) => of(t) !== v;
  }
  m = /^(?:tag|tags)\s+(includes?|do not include|does not include|is)?\s*(#?[^\s]+)$/i.exec(s);
  if (m) {
    const tag = '#' + m[2].replace(/^#/, '').toLowerCase();
    const has = (t: Task) => t.tags.some((x) => x === tag || x.startsWith(tag + '/'));
    return m[1] && /not/i.test(m[1]) ? (t) => !has(t) : has;
  }
  m = /^#([^\s]+)$/.exec(s);
  if (m) {
    const tag = '#' + m[1].toLowerCase();
    return (t) => t.tags.some((x) => x === tag || x.startsWith(tag + '/'));
  }
  m = /^priority\s+(?:is\s+)?(above|below|not)?\s*(\w+)$/.exec(l);
  if (m) {
    const p = priorityOf(m[2]);
    if (!p) return null;
    const rank = PRIORITY_RANK[p];
    if (m[1] === 'above') return (t) => PRIORITY_RANK[t.priority] > rank;
    if (m[1] === 'below') return (t) => PRIORITY_RANK[t.priority] < rank;
    if (m[1] === 'not') return (t) => t.priority !== p;
    return (t) => t.priority === p;
  }
  m = /^status\s+(?:is\s+)?(not\s+)?(.+)$/.exec(l);
  if (m) {
    const want = m[2].trim();
    const def = STATUSES.find((d) => d.name.toLowerCase() === want || `"${d.char}"` === want || `'${d.char}'` === want);
    const types = ['todo', 'doing', 'done', 'cancelled'];
    if (!def && !types.includes(want)) return null;
    const ok = (t: Task) => (def ? t.status === def.char || (def.char === 'x' && t.status === 'X') : t.type === want);
    return m[1] ? (t) => !ok(t) : ok;
  }
  return null;
}

// Display options other task tools put in their query blocks. They change nothing here.
const IGNORED = /^(hide|show|short mode|full mode|explain|ignore global query|layout|query)\b/i;

export function parseQuery(src: string, today: number): Query {
  const q: Query = { filters: [], group: 'none', sort: [], errors: [], mentionsDone: false };
  src.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith('#') && !/^#[^\s#]/.test(line) || line.startsWith('//') || IGNORED.test(line)) return;
    const l = line.toLowerCase();
    let m = /^group by\s+(\w+)(?:\s+reverse)?$/.exec(l);
    if (m) {
      const g = ({ due: 'due', date: 'due', happens: 'due', scheduled: 'scheduled', file: 'file', filename: 'file', path: 'file', folder: 'folder', tag: 'tag', tags: 'tag', priority: 'priority', status: 'status', none: 'none' } as const)[m[1]];
      if (g) q.group = g;
      else q.errors.push({ line: i + 1, text: line });
      return;
    }
    m = /^sort by\s+(\w+)(\s+reverse)?$/.exec(l);
    if (m) {
      const k = ({ due: 'due', scheduled: 'scheduled', start: 'start', priority: 'priority', file: 'file', filename: 'file', path: 'file', text: 'text', description: 'text', status: 'status', created: 'created', done: 'done' } as const)[m[1]];
      if (k) q.sort.push({ key: k, reverse: !!m[2] });
      else q.errors.push({ line: i + 1, text: line });
      return;
    }
    m = /^limit\s+(?:to\s+)?(\d+)(?:\s+tasks)?$/.exec(l);
    if (m) {
      q.limit = +m[1];
      return;
    }
    const parts = line.split(/\s+OR\s+/);
    const fs = parts.map((p) => clause(p, today));
    if (fs.some((f) => !f)) {
      q.errors.push({ line: i + 1, text: line });
      return;
    }
    if (/\b(done|cancelled|status|completed)\b/i.test(line) && !/^not done$/i.test(line)) q.mentionsDone = true;
    q.filters.push(fs.length === 1 ? fs[0]! : (t, c) => fs.some((f) => f!(t, c)));
  });
  return q;
}

const cmpNum = (a: number | undefined, b: number | undefined) => (a === b ? 0 : a === undefined ? 1 : b === undefined ? -1 : a - b);
const STATUS_ORDER: Record<Task['type'], number> = { doing: 0, todo: 1, done: 2, cancelled: 3 };

export function compareBy(key: SortKey): (a: Task, b: Task) => number {
  switch (key) {
    case 'priority': return (a, b) => PRIORITY_RANK[b.priority] - PRIORITY_RANK[a.priority];
    case 'file': return (a, b) => a.path.localeCompare(b.path) || a.line - b.line;
    case 'text': return (a, b) => a.description.localeCompare(b.description);
    case 'status': return (a, b) => STATUS_ORDER[a.type] - STATUS_ORDER[b.type];
    default: return (a, b) => cmpNum(a[key], b[key]);
  }
}

/** Default order: due date (or scheduled), then priority, then file position. */
export function defaultCompare(a: Task, b: Task): number {
  return cmpNum(a.due ?? a.scheduled, b.due ?? b.scheduled) || PRIORITY_RANK[b.priority] - PRIORITY_RANK[a.priority] || a.path.localeCompare(b.path) || a.line - b.line;
}

export function sortTasks(tasks: Task[], sort: Query['sort']): Task[] {
  const cmps = sort.map((s) => {
    const c = compareBy(s.key);
    return s.reverse ? (a: Task, b: Task) => -c(a, b) : c;
  });
  return tasks.sort((a, b) => {
    for (const c of cmps) {
      const r = c(a, b);
      if (r) return r;
    }
    return defaultCompare(a, b);
  });
}

const SHORT_MONTHS = MONTH_NAMES.map((m) => m[0].toUpperCase() + m.slice(1, 3));
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** "Today", "Tomorrow", "Yesterday", "Friday" within the week ahead, else "Dec 24" or "Dec 24, 2027". */
export function dayLabel(day: number, today: number, long = false): string {
  const diff = day - today;
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  if (diff === -1) return 'Yesterday';
  const { y, m, d } = ymd(day);
  if (diff > 1 && diff < 7) return long ? `${WEEKDAYS[weekday(day)]}, ${SHORT_MONTHS[m - 1]} ${d}` : WEEKDAYS[weekday(day)].slice(0, 3);
  const base = `${SHORT_MONTHS[m - 1]} ${d}`;
  return y === ymd(today).y ? base : `${base}, ${y}`;
}

const PRIORITY_TITLES: Record<Priority, string> = { highest: 'Highest priority', high: 'High priority', medium: 'Medium priority', none: 'No priority', low: 'Low priority', lowest: 'Lowest priority' };

/** Groups in display order. Tasks with several tags appear under each of them. */
export function groupTasks(tasks: Task[], by: GroupKey, today: number): Group[] {
  if (by === 'none') return [{ key: 'all', title: '', tasks }];
  const groups = new Map<string, Group>();
  const order: string[] = [];
  const add = (key: string, title: string, t: Task, day?: number) => {
    let g = groups.get(key);
    if (!g) {
      groups.set(key, (g = { key, title, tasks: [] }));
      if (day !== undefined) g.day = day;
      order.push(key);
    }
    g.tasks.push(t);
  };
  for (const t of tasks) {
    switch (by) {
      case 'due':
      case 'scheduled': {
        const d = by === 'due' ? t.due ?? t.scheduled : t.scheduled;
        if (d === undefined) add('~nodate', 'No date', t);
        else if (d < today) add('!overdue', 'Overdue', t);
        else if (d - today < 7) add(formatDay(d), dayLabel(d, today, true), t, d);
        else add('}later', 'Later', t);
        break;
      }
      case 'file': add(t.path, t.path.replace(/\.md$/i, ''), t); break;
      case 'folder': add(dirOf(t.path) || '/', dirOf(t.path) || 'Vault root', t); break;
      case 'tag':
        if (!t.tags.length) add('~', 'No tag', t);
        for (const tag of new Set(t.tags)) add(tag, tag, t);
        break;
      case 'priority': add(String(9 - PRIORITY_RANK[t.priority]), PRIORITY_TITLES[t.priority], t); break;
      case 'status': add(String(STATUS_ORDER[t.type]) + t.status, statusName(t.status), t); break;
    }
  }
  return order.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).map((k) => groups.get(k)!);
}

/** Runs a parsed query. Done and cancelled tasks are left out unless a filter mentions them. */
export function runQuery(q: Query, tasks: Iterable<Task>, ctx: QueryContext): { groups: Group[]; total: number } {
  const out: Task[] = [];
  outer: for (const t of tasks) {
    if (!q.mentionsDone && (t.type === 'done' || t.type === 'cancelled')) continue;
    for (const f of q.filters) if (!f(t, ctx)) continue outer;
    out.push(t);
  }
  sortTasks(out, q.sort);
  const total = out.length;
  const limited = q.limit !== undefined ? out.slice(0, q.limit) : out;
  return { groups: groupTasks(limited, q.group, ctx.today), total };
}
