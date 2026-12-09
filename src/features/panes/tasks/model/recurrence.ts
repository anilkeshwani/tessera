import { addMonths, daysInMonth, dayOf, formatDay, monthIndex, MONTH_NAMES, parseDay, weekday, weekdayIndex, weekStart, ymd, WEEKDAY_NAMES } from './days';

/**
 * A repeat rule such as "every 2 weeks on Monday, Thursday when done". The written text stays the
 * source of truth: Tessera parses it on demand and never rewrites a rule the user typed.
 */
export interface Rule {
  unit: 'day' | 'week' | 'month' | 'year';
  interval: number;
  /** Weekdays, 0 = Sunday. With `unit: 'day'` this is the "every weekday" form. */
  weekdays?: number[];
  /** Day of the month, 1 to 31, or -1 for the last day. */
  monthDay?: number;
  /** The nth weekday of the month (`n` 1 to 5, or -1 for the last). */
  nth?: { n: number; weekday: number };
  /** For yearly rules: the month, 1 to 12. */
  month?: number;
  /** Next date counts from the completion day instead of the previous date. */
  whenDone: boolean;
  /** Last day an occurrence may fall on. */
  until?: number;
}

/** Largest interval a rule may have; larger ones are treated as unreadable. */
export const MAX_INTERVAL = 1000;
/** Occurrences past this day (9999-12-31) are not produced. */
const LAST_DAY = 2932896;

const ORDINAL_WORDS: Record<string, number> = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, last: -1 };
const UNIT_WORDS: Record<string, Rule['unit']> = {
  day: 'day', days: 'day', week: 'week', weeks: 'week', month: 'month', months: 'month', year: 'year', years: 'year',
};
const ADVERBS: Record<string, Rule['unit']> = { daily: 'day', weekly: 'week', monthly: 'month', yearly: 'year', annually: 'year' };

function ordinal(w: string | undefined): number | null {
  if (!w) return null;
  if (w in ORDINAL_WORDS) return ORDINAL_WORDS[w];
  const m = /^(\d{1,2})(?:st|nd|rd|th)?$/.exec(w);
  return m && +m[1] >= 1 && +m[1] <= 31 ? +m[1] : null;
}

/** Parses a rule, or returns null when any part of the text is not understood. */
export function parseRule(text: string): Rule | null {
  const words = text.toLowerCase().replace(/,/g, ' , ').replace(/[!.]/g, ' ').split(/\s+/).filter(Boolean);
  let i = 0;
  const peek = (k = 0) => words[i + k];
  const take = (w: string) => (peek() === w ? (i++, true) : false);
  const rule: Rule = { unit: 'day', interval: 1, whenDone: false };

  const weekdayList = (): number[] | null => {
    const out: number[] = [];
    while (i < words.length) {
      if (peek() === ',' || peek() === 'and') { i++; continue; }
      const w = peek();
      if (w === 'weekday' || w === 'weekdays') { out.push(1, 2, 3, 4, 5); i++; continue; }
      if (w === 'weekend' || w === 'weekends') { out.push(0, 6); i++; continue; }
      const d = weekdayIndex(w.replace(/s$/, ''));
      const d2 = d >= 0 ? d : weekdayIndex(w);
      if (d2 < 0) break;
      out.push(d2);
      i++;
    }
    return out.length ? [...new Set(out)].sort((a, b) => a - b) : null;
  };

  if (peek() && peek() in ADVERBS) {
    rule.unit = ADVERBS[words[i++]];
  } else {
    if (!take('every')) return null;
    const n = peek();
    if (n === 'other') { rule.interval = 2; i++; }
    else if (n && /^\d+$/.test(n)) {
      // Rules come from note text, so absurd intervals are refused instead of computed.
      if (n.length > 4 || +n > MAX_INTERVAL) return null;
      rule.interval = Math.max(1, +n);
      i++;
    }
    const u = peek();
    if (u && u in UNIT_WORDS) {
      rule.unit = UNIT_WORDS[u];
      i++;
    } else if (u && monthIndex(u) && rule.interval === 1) {
      // "every December 24" or "every January on the 3rd".
      rule.unit = 'year';
      rule.month = monthIndex(u);
      i++;
      const d = ordinal(peek());
      if (d && d > 0) { rule.monthDay = d; i++; }
    } else {
      const days = weekdayList();
      if (!days) return null;
      const isWorkweek = days.join() === '1,2,3,4,5';
      rule.unit = isWorkweek && rule.interval === 1 ? 'day' : 'week';
      rule.weekdays = days;
    }
  }

  while (i < words.length) {
    if (take(',')) continue;
    if (take('when')) {
      if (!take('done')) return null;
      rule.whenDone = true;
      continue;
    }
    if (take('until') || take('ending') || (peek() === 'ends' && (i++, true))) {
      take('on');
      const rest = words.slice(i).join(' ');
      const m = /^(\d{4}-\d{2}-\d{2})/.exec(rest);
      const until = m ? parseDay(m[1]) : null;
      if (until === null) return null;
      rule.until = until;
      i++;
      continue;
    }
    if (take('in') && rule.unit === 'year') {
      const mo = monthIndex(peek() ?? '');
      if (!mo) return null;
      rule.month = mo;
      i++;
      continue;
    }
    if (take('on')) {
      take('the');
      take('day');
      if (rule.unit === 'week' || (rule.unit === 'day' && !rule.weekdays)) {
        const days = weekdayList();
        if (!days) return null;
        rule.unit = 'week';
        rule.weekdays = days;
        continue;
      }
      if (rule.unit === 'month' || rule.unit === 'year') {
        const mo = rule.unit === 'year' ? monthIndex(peek() ?? '') : 0;
        if (mo) {
          // "on December 24"
          rule.month = mo;
          i++;
          const d = ordinal(peek());
          if (d === null || d < 0) return null;
          rule.monthDay = d;
          i++;
          continue;
        }
        const n = ordinal(peek());
        if (n === null) return null;
        i++;
        const next = peek();
        const wd = next ? weekdayIndex(next) : -1;
        if (wd >= 0 && rule.unit === 'month') {
          // A month has at most five of any weekday; "6th Friday" never occurs.
          if (n > 5) return null;
          rule.nth = { n, weekday: wd };
          i++;
        } else {
          if (next === 'day') i++;
          rule.monthDay = n;
          if (take('of')) {
            const m2 = monthIndex(peek() ?? '');
            if (!m2 || rule.unit !== 'year') return null;
            rule.month = m2;
            i++;
          } else if (rule.unit === 'year') {
            const m2 = monthIndex(peek() ?? '');
            if (m2) { rule.month = m2; i++; }
          }
        }
        continue;
      }
      return null;
    }
    return null;
  }
  if (rule.monthDay !== undefined && rule.month && rule.monthDay > daysInMonth(2024, rule.month)) return null;
  return rule;
}

function nthWeekday(y: number, m: number, n: number, wd: number): number | null {
  if (n === -1) {
    const last = dayOf(y, m, daysInMonth(y, m));
    return last - ((weekday(last) - wd + 7) % 7);
  }
  const first = dayOf(y, m, 1);
  const d = first + ((wd - weekday(first) + 7) % 7) + (n - 1) * 7;
  return ymd(d).m === m ? d : null;
}

/** First occurrence of `rule` strictly after day `ref`, or null when the rule has ended. */
export function nextOccurrence(rule: Rule, ref: number): number | null {
  let out: number | null = null;
  const { interval } = rule;
  if (rule.unit === 'day') {
    if (rule.weekdays) {
      for (let d = ref + 1; d <= ref + 7; d++) if (rule.weekdays.includes(weekday(d))) { out = d; break; }
    } else out = ref + interval;
  } else if (rule.unit === 'week') {
    if (!rule.weekdays) out = ref + 7 * interval;
    else {
      // Weeks count from the reference week; only every `interval`-th week holds occurrences.
      const w0 = weekStart(ref);
      const first = (from: number, week: number) => {
        for (let d = Math.max(from, week); d < week + 7; d++) if (rule.weekdays!.includes(weekday(d))) return d;
        return null;
      };
      out = first(ref + 1, w0) ?? first(w0 + 7 * interval, w0 + 7 * interval);
    }
  } else if (rule.unit === 'month') {
    const explicit = rule.monthDay !== undefined || !!rule.nth;
    for (let k = explicit ? 0 : 1; k < 200 && out === null; k++) {
      const base = addMonths(ref, k * interval, 1);
      const { y, m } = ymd(base);
      let t: number | null;
      if (rule.nth) t = nthWeekday(y, m, rule.nth.n, rule.nth.weekday);
      else if (rule.monthDay !== undefined) t = dayOf(y, m, rule.monthDay === -1 ? daysInMonth(y, m) : Math.min(rule.monthDay, daysInMonth(y, m)));
      else t = addMonths(ref, k * interval);
      if (t !== null && t > ref) out = t;
    }
  } else {
    const r = ymd(ref);
    const month = rule.month ?? r.m;
    const explicit = rule.month !== undefined || rule.monthDay !== undefined;
    for (let k = explicit ? 0 : 1; k < 50 && out === null; k++) {
      const y = r.y + k * interval;
      const want = rule.monthDay === -1 ? daysInMonth(y, month) : rule.monthDay ?? r.d;
      const t = dayOf(y, month, Math.min(want, daysInMonth(y, month)));
      if (t > ref) out = t;
    }
  }
  if (out !== null && ((rule.until !== undefined && out > rule.until) || out > LAST_DAY)) return null;
  return out;
}

const SHORT_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
const ord = (n: number) => (n === -1 ? 'last' : n + (n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'));

/** Canonical rule text, as Tessera writes it. */
export function ruleText(r: Rule): string {
  let s = 'every';
  if (r.unit === 'day' && r.weekdays) s += r.weekdays.join() === '1,2,3,4,5' ? ' weekday' : ' ' + r.weekdays.map((d) => WEEKDAY_NAMES[d]).join(', ');
  else s += r.interval > 1 ? ` ${r.interval} ${r.unit}s` : ` ${r.unit}`;
  if (r.unit === 'week' && r.weekdays) s += ' on ' + r.weekdays.map((d) => cap(WEEKDAY_NAMES[d])).join(', ');
  if (r.unit === 'month' && r.nth) s += ` on the ${ord(r.nth.n)} ${cap(WEEKDAY_NAMES[r.nth.weekday])}`;
  else if (r.unit === 'month' && r.monthDay !== undefined) s += r.monthDay === -1 ? ' on the last day' : ` on the ${ord(r.monthDay)}`;
  if (r.unit === 'year' && r.month) s += ` on ${cap(MONTH_NAMES[r.month - 1])} ${r.monthDay === -1 ? 'last' : r.monthDay ?? ''}`.trimEnd();
  if (r.whenDone) s += ' when done';
  if (r.until !== undefined) s += ` until ${formatDay(r.until)}`;
  return s;
}

/** A short label for a chip: "Daily", "Every 2 weeks", "Mon, Thu", "Monthly, last day". */
export function ruleLabel(r: Rule): string {
  const every = (u: string, adv: string) => (r.interval > 1 ? `Every ${r.interval} ${u}s` : adv);
  let s: string;
  if (r.unit === 'day') s = r.weekdays ? (r.weekdays.join() === '1,2,3,4,5' ? 'Weekdays' : r.weekdays.map((d) => SHORT_DAYS[d]).join(', ')) : every('day', 'Daily');
  else if (r.unit === 'week') s = r.weekdays ? (r.interval > 1 ? `Every ${r.interval} weeks, ` : '') + r.weekdays.map((d) => SHORT_DAYS[d]).join(', ') : every('week', 'Weekly');
  else if (r.unit === 'month') {
    s = every('month', 'Monthly');
    if (r.nth) s += `, ${ord(r.nth.n)} ${SHORT_DAYS[r.nth.weekday]}`;
    else if (r.monthDay !== undefined) s += r.monthDay === -1 ? ', last day' : `, ${ord(r.monthDay)}`;
  } else {
    s = every('year', 'Yearly');
    if (r.month) s += `, ${cap(MONTH_NAMES[r.month - 1]).slice(0, 3)}${r.monthDay ? ' ' + (r.monthDay === -1 ? 'last' : r.monthDay) : ''}`;
  }
  if (r.whenDone) s += ' after done';
  return s;
}
