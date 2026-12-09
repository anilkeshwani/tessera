import { addMonths, dayOf, daysInMonth, monthIndex, parseDay, weekday, weekdayIndex, weekStart, ymd } from './days';

/** A day and optional time read from a phrase such as "fri 9am", "in 3 days" or "dec 24 at 14:30". */
export interface When {
  day: number;
  /** Minutes after midnight. */
  time?: number;
}

/** "9", "9am", "9:30", "9.30pm", "14:00", "noon". Returns minutes or null. */
export function parseTimeWord(s: string): number | null {
  const w = s.toLowerCase();
  if (w === 'noon' || w === 'midday') return 12 * 60;
  if (w === 'midnight') return 0;
  const m = /^(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a|p)?$/.exec(w);
  if (!m) return null;
  let h = +m[1];
  const mi = m[2] ? +m[2] : 0;
  if (mi > 59) return null;
  if (m[3]) {
    if (h < 1 || h > 12) return null;
    if (m[3][0] === 'p' && h !== 12) h += 12;
    if (m[3][0] === 'a' && h === 12) h = 0;
  } else if (!m[2]) return null;
  return h < 24 ? h * 60 + mi : null;
}

const PARTS_OF_DAY: Record<string, number> = { morning: 9 * 60, afternoon: 14 * 60, evening: 18 * 60, tonight: 20 * 60 };

/**
 * Reads a date phrase relative to `today` (a day number). Returns null unless the whole phrase is
 * understood, so half-typed words do not produce a date.
 */
export function parseWhen(phrase: string, today: number): When | null {
  let s = phrase.toLowerCase().trim().replace(/,/g, ' ').replace(/\s+/g, ' ');
  if (!s) return null;
  let time: number | undefined;
  // A trailing time: "at 9", "9am", "14:30", "noon", "evening".
  const tm = /(?:^|\s)(?:at\s+)?(\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm|a|p)?|noon|midday|midnight|morning|afternoon|evening|tonight)$/.exec(s);
  if (tm) {
    const word = tm[1].replace(/\s+/g, '');
    const bareHour = /^\d{1,2}$/.test(word);
    const withAt = bareHour && /(?:^|\s)at\s+\d{1,2}$/.test(s);
    const t = PARTS_OF_DAY[word] ?? (withAt && +word < 24 ? +word * 60 : parseTimeWord(word));
    if (t !== null && (!bareHour || withAt)) {
      time = t;
      s = s.slice(0, tm.index).trim();
      if (word === 'tonight' && !s) return { day: today, time };
    }
  }
  s = s.replace(/^(?:on|due|by)\s+/, '');
  const day = s ? parseDayPhrase(s, today) : time !== undefined ? today : null;
  if (day === null) return null;
  return time === undefined ? { day } : { day, time };
}

function parseDayPhrase(s: string, today: number): number | null {
  if (s === 'today' || s === 'tod') return today;
  if (s === 'tomorrow' || s === 'tmr' || s === 'tom' || s === 'tmrw') return today + 1;
  if (s === 'yesterday') return today - 1;
  const iso = parseDay(s);
  if (iso !== null) return iso;
  let m = /^(?:in\s+)?\+?(\d{1,3})\s*(d|day|days|w|wk|week|weeks|m|mo|month|months|y|yr|year|years)$/.exec(s);
  if (m && (s.startsWith('in') || s.startsWith('+') || m[2].length <= 2)) {
    const n = +m[1], u = m[2][0];
    if (u === 'd') return today + n;
    if (u === 'w') return today + 7 * n;
    if (u === 'm') return addMonths(today, n);
    return addMonths(today, 12 * n);
  }
  if (s === 'next week') return weekStart(today) + 7;
  if (s === 'this weekend' || s === 'weekend') {
    const sat = today + ((6 - weekday(today) + 7) % 7);
    return weekday(today) === 0 ? today : sat;
  }
  if (s === 'next weekend') return weekStart(today) + 12;
  if (s === 'next month') {
    const { y, m: mo } = ymd(addMonths(today, 1));
    return dayOf(y, mo, 1);
  }
  if (s === 'end of month' || s === 'eom') {
    const { y, m: mo } = ymd(today);
    return dayOf(y, mo, daysInMonth(y, mo));
  }
  if (s === 'next year') return dayOf(ymd(today).y + 1, 1, 1);
  m = /^(this|next)?\s*([a-z]+)$/.exec(s);
  if (m) {
    const wd = weekdayIndex(m[2]);
    if (wd >= 0) {
      if (m[1] === 'next') return weekStart(today) + 7 + ((wd + 6) % 7);
      const ahead = (wd - weekday(today) + 7) % 7;
      return today + (ahead === 0 ? (m[1] === 'this' ? 0 : 7) : ahead);
    }
  }
  // "dec 24", "december 24th 2027", "24 dec", "24th of december".
  m = /^([a-z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s+(\d{4}))?$/.exec(s) ?? null;
  let mo = 0, d = 0, y = 0;
  if (m && monthIndex(m[1])) [mo, d, y] = [monthIndex(m[1]), +m[2], m[3] ? +m[3] : 0];
  else {
    const m2 = /^(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?([a-z]+)\.?(?:\s+(\d{4}))?$/.exec(s);
    if (m2 && monthIndex(m2[2])) [mo, d, y] = [monthIndex(m2[2]), +m2[1], m2[3] ? +m2[3] : 0];
  }
  if (mo) {
    if (y) return d >= 1 && d <= daysInMonth(y, mo) ? dayOf(y, mo, d) : null;
    // Without a year, the next time that date comes round (February 29 waits for a leap year).
    for (let year = ymd(today).y; year < ymd(today).y + 9; year++) {
      if (d >= 1 && d <= daysInMonth(year, mo) && dayOf(year, mo, d) >= today) return dayOf(year, mo, d);
    }
    return null;
  }
  return null;
}
