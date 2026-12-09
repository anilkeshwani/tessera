import { createSignal, type Accessor } from 'solid-js';
import type { App } from '@/core/app';
import { dayLabel } from '../model/query';
import { formatClock, todayDay } from '../model/days';
import { reminderTime, type Task } from '../model/task';
import { toggleTasks } from '../actions';
import { defaultMinutes, taskSettings } from '../settings';
import type { TaskIndex } from '../taskIndex';
import { notifierFor } from './permission';
import { check, parseRecord, reminderKey, type ReminderEntry, type ReminderRecord } from './schedule';

/**
 * Fires reminders while the app is open. It keeps no timer longer than 30 seconds, rechecks the wall
 * clock when the window wakes or regains focus, and stores what it has shown per vault in local
 * storage so a second window on the same vault does not show a reminder twice. No network.
 */
export class ReminderService {
  private record: ReminderRecord;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private offs: (() => void)[] = [];
  private entriesCache: { version: number; key: string; list: ReminderEntry[] } | null = null;
  private disposed = false;
  /** Notification ids are short hashes; the desktop shell limits their length. */
  private ids = new Map<string, string>();
  readonly missed: Accessor<ReminderEntry[]>;
  private setMissed: (v: ReminderEntry[]) => void;
  /** For tests: the clock. */
  now: () => number = () => Date.now();

  constructor(private app: App, private index: TaskIndex) {
    this.record = parseRecord(this.read());
    [this.missed, this.setMissed] = createSignal(this.record.missed);
    const notifier = notifierFor(app);
    this.offs.push(notifier.onAction((id, action) => this.onAction(id, action)));
    const wake = () => this.tick();
    const onStorage = (e: StorageEvent) => {
      if (e.key !== this.storeKey()) return;
      this.record = parseRecord(e.newValue);
      this.setMissed(this.record.missed);
    };
    window.addEventListener('focus', wake);
    window.addEventListener('online', wake);
    window.addEventListener('storage', onStorage);
    document.addEventListener('visibilitychange', wake);
    this.offs.push(() => {
      window.removeEventListener('focus', wake);
      window.removeEventListener('online', wake);
      window.removeEventListener('storage', onStorage);
      document.removeEventListener('visibilitychange', wake);
    });
    void index.ready.then(() => this.tick());
  }

  private storeKey(): string {
    return `tessera:tasks-reminders:${this.app.fs.kind}:${this.app.fs.name}`;
  }

  private read(): string | null {
    try {
      return localStorage.getItem(this.storeKey());
    } catch {
      return null;
    }
  }

  private write(): void {
    try {
      localStorage.setItem(this.storeKey(), JSON.stringify(this.record));
    } catch {
      /* storage full or private mode: reminders still fire this session */
    }
  }

  /** Reminder times of every open task, rebuilt only when the index or the settings change. */
  entries(): ReminderEntry[] {
    const s = taskSettings(this.app);
    const v = this.index.version();
    const settingsKey = `${s.defaultTime}|${s.remindAllDue}`;
    if (this.entriesCache?.version === v && this.entriesCache.key === settingsKey) return this.entriesCache.list;
    const opts = { defaultTime: defaultMinutes(s), allDue: s.remindAllDue };
    const list: ReminderEntry[] = [];
    for (const t of this.index.all()) {
      if (!t.reminder && !(opts.allDue && t.due !== undefined)) continue;
      const at = reminderTime(t, opts);
      if (at !== null) list.push({ key: reminderKey(t.path, t.description, at), at, path: t.path, line: t.line, text: t.description });
    }
    this.entriesCache = { version: v, key: settingsKey, list };
    return list;
  }

  tick = (): void => {
    if (this.disposed) return;
    clearTimeout(this.timer);
    const run = () => {
      if (this.disposed) return;
      // Another window may have fired some of these already.
      this.record = parseRecord(this.read());
      const enabled = taskSettings(this.app).reminders;
      const r = check(enabled ? this.entries() : [], this.record, this.now());
      this.record = r.record;
      this.write();
      this.setMissed(this.record.missed);
      for (const e of r.fire) void this.show(e);
      this.timer = setTimeout(this.tick, r.wait);
    };
    const locks = (navigator as Navigator & { locks?: { request(name: string, fn: () => void): Promise<unknown> } }).locks;
    if (locks) void locks.request(this.storeKey(), run).catch(run);
    else run();
  };

  private async show(e: ReminderEntry): Promise<void> {
    const t = this.find(e);
    const name = e.path.slice(e.path.lastIndexOf('/') + 1).replace(/\.md$/i, '');
    const label = t?.due !== undefined ? dayLabel(t.due, todayDay(), true) : '';
    const due = label ? `Due ${/^(Today|Tomorrow|Yesterday)$/.test(label) ? label.toLowerCase() : label}` : `At ${formatClock(new Date(e.at).getHours() * 60 + new Date(e.at).getMinutes())}`;
    const ok = await notifierFor(this.app).show({
      id: this.idOf(e.key), title: (e.text || 'Task reminder').slice(0, 200), body: `${due} · ${name}`,
      actions: [{ id: 'done', label: 'Done' }, { id: 'snooze', label: 'Snooze 10 min' }],
    });
    // Without system notifications the reminder still shows, inside the app.
    if (!ok) this.app.ui.notice(`Reminder: ${e.text} (${name})`, { timeout: 15_000 });
  }

  private idOf(key: string): string {
    let h = 2166136261;
    for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
    const id = `tessera-reminder-${(h >>> 0).toString(36)}`;
    this.ids.set(id, key);
    return id;
  }

  /** The task a reminder came from, found again by note and text since its line may have moved. */
  find(e: Pick<ReminderEntry, 'path' | 'text' | 'line'>): Task | undefined {
    const tasks = this.index.tasksIn(e.path);
    return tasks.find((t) => t.line === e.line && t.description === e.text) ?? tasks.find((t) => t.description === e.text);
  }

  private onAction(id: string, action?: string): void {
    const key = this.ids.get(id);
    const e = key && [...this.entries(), ...this.record.snoozed, ...this.record.missed].find((x) => x.key === key);
    if (!e) return;
    if (action === 'done') void this.done(e);
    else if (action === 'snooze') this.snooze(e, 10 * 60_000);
    else this.open(e);
  }

  open(e: ReminderEntry): void {
    const t = this.find(e);
    void this.app.workspace.openFile(e.path, { state: { line: t?.line ?? e.line } });
  }

  async done(e: ReminderEntry): Promise<void> {
    const t = this.find(e);
    if (t) await toggleTasks(this.app, this.index, [t]);
    this.dismiss(e);
  }

  snooze(e: ReminderEntry, ms: number): void {
    const at = this.now() + ms;
    this.record = parseRecord(this.read());
    this.record.snoozed.push({ ...e, at, key: `${e.key}\u0000snooze@${at}` });
    this.record.missed = this.record.missed.filter((m) => m.key !== e.key);
    this.write();
    this.setMissed(this.record.missed);
    this.tick();
  }

  dismiss(e: ReminderEntry | null): void {
    this.record = parseRecord(this.read());
    this.record.missed = e ? this.record.missed.filter((m) => m.key !== e.key) : [];
    this.write();
    this.setMissed(this.record.missed);
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.timer);
    this.offs.forEach((o) => o());
  }
}
