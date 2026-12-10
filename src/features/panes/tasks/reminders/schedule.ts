/**
 * Decides which reminders fire, from a list of reminder times and a small persisted record. Pure, so
 * sleep, clock changes and missed launches can be tested with a fake clock.
 */

export interface ReminderEntry {
  /** Stable across line moves: note path, task text and the reminder time. */
  key: string;
  at: number;
  path: string;
  line: number;
  text: string;
}

export interface ReminderRecord {
  /** Last time the scheduler looked; null before the first run on this vault. */
  lastCheck: number | null;
  /** Keys already shown or filed as missed, newest last. */
  fired: string[];
  /** Reminders whose time passed while the app was closed or the computer slept. */
  missed: ReminderEntry[];
  /** Reminders snoozed to a later time. */
  snoozed: ReminderEntry[];
}

/** A reminder this late is filed in the inbox instead of shown as a notification. */
export const FRESH_MS = 10 * 60_000;
/** The timer never sleeps longer than this, so sleep and clock changes are noticed soon after. */
export const MAX_WAIT_MS = 30_000;
const KEEP_FIRED = 2000;
const KEEP_MISSED = 200;

export function emptyRecord(): ReminderRecord {
  return { lastCheck: null, fired: [], missed: [], snoozed: [] };
}

export function reminderKey(path: string, text: string, at: number): string {
  return `${path}\u0000${text}\u0000${at}`;
}

export interface CheckResult {
  fire: ReminderEntry[];
  missed: ReminderEntry[];
  record: ReminderRecord;
  /** Milliseconds until the next check. */
  wait: number;
  /** Fresh reminders past MAX_FIRE, filed in `missed`; the caller shows one summary for them. */
  overflow: number;
}

/** At most this many system notifications per check; the rest go to the missed list. */
export const MAX_FIRE = 5;

/**
 * Reminders due in (lastCheck, now], widened to the last FRESH_MS: recent ones fire, older ones go
 * to the inbox. The first run on
 * a vault only records the time, so opening an existing vault does not file every past reminder.
 * When the clock moved backward, the window restarts at `now`.
 */
export function check(entries: readonly ReminderEntry[], rec: ReminderRecord, now: number): CheckResult {
  const all = [...entries, ...rec.snoozed];
  const fire: ReminderEntry[] = [];
  const missed: ReminderEntry[] = [];
  const record: ReminderRecord = { ...rec, fired: rec.fired.slice(), missed: rec.missed.slice(), snoozed: rec.snoozed.filter((s) => s.at > now) };
  const seen = new Set(rec.fired);
  const take = (e: ReminderEntry) => {
    seen.add(e.key);
    (now - e.at <= FRESH_MS ? fire : missed).push(e);
  };
  if (rec.lastCheck !== null && rec.lastCheck <= now) {
    // Fresh reminders are looked at again, so one indexed a moment late (a synced note, a slow
    // first index) still fires; the fired list keeps each from showing twice.
    const from = Math.min(rec.lastCheck, now - FRESH_MS);
    // In the look-back part, a task whose text changed after its reminder fired is the same reminder.
    const shown = new Set(rec.fired.map((k) => k.slice(0, k.indexOf('\u0000')) + '\u0000' + k.slice(k.lastIndexOf('\u0000') + 1)));
    for (const e of entries) {
      if (e.at <= from || e.at > now || seen.has(e.key)) continue;
      if (e.at <= rec.lastCheck && shown.has(`${e.path}\u0000${e.at}`)) continue;
      take(e);
    }
  }
  // A snooze survives clock changes and a lost record, but not its task: a snoozed reminder whose
  // task was completed, deleted or lost its reminder is dropped.
  const live = new Set(entries.map((e) => `${e.path}\u0000${e.text}`));
  for (const e of rec.snoozed) if (e.at <= now && !seen.has(e.key) && live.has(`${e.path}\u0000${e.text}`)) take(e);
  const overflow = Math.max(0, fire.length - MAX_FIRE);
  if (overflow) missed.push(...fire.splice(MAX_FIRE));
  for (const e of [...fire, ...missed]) record.fired.push(e.key);
  if (record.fired.length > KEEP_FIRED) record.fired.splice(0, record.fired.length - KEEP_FIRED);
  record.missed.push(...missed);
  if (record.missed.length > KEEP_MISSED) record.missed.splice(0, record.missed.length - KEEP_MISSED);
  record.lastCheck = now;
  let next = Infinity;
  for (const e of all) if (e.at > now && e.at < next) next = e.at;
  const wait = Math.max(250, Math.min(MAX_WAIT_MS, next - now));
  return { fire, missed, record, wait, overflow };
}

export function parseRecord(raw: string | null): ReminderRecord {
  if (!raw) return emptyRecord();
  try {
    const v = JSON.parse(raw) as Partial<ReminderRecord>;
    const list = (x: unknown) => (Array.isArray(x) ? x.filter((e): e is ReminderEntry => !!e && typeof e === 'object' && typeof (e as ReminderEntry).key === 'string' && typeof (e as ReminderEntry).at === 'number') : []);
    return {
      lastCheck: typeof v.lastCheck === 'number' ? v.lastCheck : null,
      fired: Array.isArray(v.fired) ? v.fired.filter((k): k is string => typeof k === 'string') : [],
      missed: list(v.missed),
      snoozed: list(v.snoozed),
    };
  } catch {
    return emptyRecord();
  }
}
