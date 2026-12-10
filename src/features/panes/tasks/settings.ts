import type { App } from '@/core/app';
import { parseClock } from './model/days';
import type { FieldFormat } from './model/fields';

/** Stored in the vault settings under `data.tasks`. */
export interface TaskSettings {
  /** Write the done date (and cancelled date) when a task with fields closes. */
  stampDone: boolean;
  /** Also date plain checklist items, lines with no task field. */
  stampPlain: boolean;
  /** Convention for fields Tessera adds to a line. */
  format: FieldFormat;
  /** Where the next occurrence of a repeating task goes. */
  placement: 'above' | 'below';
  /** Completing a late repeating task moves it past today. */
  skipPast: boolean;
  /** Show date, repeat and priority chips in live preview. */
  chips: boolean;
  /** Characters that open date suggestions on a task line. Empty turns typing suggestions off. */
  trigger: string;
  /** Notify when a reminder is due. */
  reminders: boolean;
  /** "HH:MM" for reminders that name a day but no time. */
  defaultTime: string;
  /** Also remind about every open task due on a day, at the default time. */
  remindAllDue: boolean;
}

export const DEFAULT_SETTINGS: TaskSettings = {
  stampDone: true,
  stampPlain: false,
  format: 'emoji',
  placement: 'above',
  skipPast: false,
  chips: true,
  trigger: '@',
  reminders: true,
  defaultTime: '09:00',
  remindAllDue: false,
};

export function taskSettings(app: App): TaskSettings {
  const s = { ...DEFAULT_SETTINGS, ...app.settings.data<Partial<TaskSettings>>('tasks', {}) };
  if (parseClock(s.defaultTime) === null) s.defaultTime = DEFAULT_SETTINGS.defaultTime;
  if (s.format !== 'dataview') s.format = 'emoji';
  return s;
}

export function setTaskSettings(app: App, patch: Partial<TaskSettings>): void {
  app.settings.setData('tasks', { ...app.settings.data<Partial<TaskSettings>>('tasks', {}), ...patch });
}

export function defaultMinutes(s: TaskSettings): number {
  return parseClock(s.defaultTime) ?? 9 * 60;
}
