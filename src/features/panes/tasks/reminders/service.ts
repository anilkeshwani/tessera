import { createSignal, type Accessor } from 'solid-js';
import type { App } from '@/core/app';
import { dayLabel } from '../model/query';
import { formatClock, todayDay } from '../model/days';
import { reminderTime, type Task } from '../model/task';
import { setStatusOf } from '../actions';
import { isClosed } from '../model/status';
import { defaultMinutes, taskSettings } from '../settings';
import type { TaskIndex } from '../taskIndex';
import { notifierFor } from './permission';
import { check, parseRecord, reminderKey, type ReminderEntry, type ReminderRecord } from './schedule';

/**
 * Fires reminders while the app is open. It keeps no timer longer than 30 seconds, rechecks the wall
 * clock when the window wakes or regains focus, and stores what it has shown per vault in local
 * storage so a second window on the same vault does not show a reminder twice. No network.
 */
const isOpen = (t: Task) => !isClosed(t.status);

export class ReminderService {
  private record: ReminderRecord;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private offs: (() => void)[] = [];
  private entriesCache: { version: number; key: string; list: ReminderEntry[] } | null = null;
  private disposed = false;
  /** Notification ids are short hashes; the desktop shell limits their length. */
  private ids = new Map<string, ReminderEntry>();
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
    // Folder names repeat across vaults, so the key uses the registry id: Electron exposes it as
    // `vault.id`, the web OPFS adapter keeps it as the last segment of its root (`vaults/<id>`).
    const fs = this.app.fs as unknown as { kind: string; name: string; vault?: { id?: unknown }; rootSegments?: unknown };
    const id = typeof fs.vault?.id === 'string' ? fs.vault.id : Array.isArray(fs.rootSegments) && typeof fs.rootSegments[1] === 'string' ? fs.rootSegments[1] : null;
    return `tessera:tasks-reminders:${fs.kind}:${id ? 'id:' + id : fs.name}`;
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
    const v = this.index.changes;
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
      if (r.overflow) void this.summarize(r.overflow);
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
      id: this.idOf(e), title: (e.text || 'Task reminder').slice(0, 200), body: `${due} · ${name}`,
      actions: [{ id: 'done', label: 'Done' }, { id: 'snooze', label: 'Snooze 10 min' }],
    });
    // Without system notifications the reminder still shows, inside the app.
    if (!ok) this.app.ui.notice(`Reminder: ${e.text} (${name})`, { timeout: 15_000 });
  }

  private async summarize(n: number): Promise<void> {
    const title = `${n} more ${n === 1 ? 'reminder' : 'reminders'}`;
    const ok = await notifierFor(this.app).show({ id: 'tessera-reminders-more', title, body: 'Listed under missed reminders in the status bar.' });
    if (!ok) this.app.ui.notice(`${title}, listed under missed reminders in the status bar.`, { timeout: 15_000 });
  }

  private idOf(e: ReminderEntry): string {
    const key = e.key;
    let h = 2166136261;
    for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
    const id = `tessera-reminder-${(h >>> 0).toString(36)}`;
    this.ids.set(id, e);
    if (this.ids.size > 200) this.ids.delete(this.ids.keys().next().value!);
    return id;
  }

  /** The task a reminder came from, found again by note and text since its line may have moved. */
  find(e: Pick<ReminderEntry, 'path' | 'text' | 'line'>): Task | undefined {
    const tasks = this.index.tasksIn(e.path);
    return tasks.find((t) => t.line === e.line && t.description === e.text) ?? tasks.find((t) => t.description === e.text);
  }

  private onAction(id: string, action?: string): void {
    const e = this.ids.get(id);
    if (!e) return;
    if (action === 'done') void this.done(e);
    else if (action === 'snooze') this.snooze(e, 10 * 60_000);
    else this.open(e);
  }

  open(e: ReminderEntry): void {
    const t = this.find(e);
    void this.app.workspace.openFile(e.path, { state: { line: t?.line ?? e.line } });
  }

  /**
   * Completes the open task this reminder was for: same note, same text, and a reminder that still
   * falls at the original time. A task already completed, or a repeating task's next occurrence,
   * is left alone; the reminder is cleared either way.
   */
  async done(e: ReminderEntry): Promise<void> {
    const original = Number(e.key.split('\u0000')[2]);
    const at = Number.isFinite(original) ? original : e.at;
    const s = taskSettings(this.app);
    const opts = { defaultTime: defaultMinutes(s), allDue: s.remindAllDue };
    const same = this.index.tasksIn(e.path).filter((t) => t.description === e.text && isOpen(t) && reminderTime(t, opts) === at);
    const t = same.find((x) => x.line === e.line) ?? same[0];
    if (t) await setStatusOf(this.app, this.index, [t], 'x');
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
