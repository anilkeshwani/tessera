import { createMemo, createSignal, Show } from 'solid-js';
import type { App } from '@/core/app';
import { Button, Select, SettingHeading, SettingRow, TextInput, Toggle } from '@/ui/primitives/controls';
import { setTaskSettings, taskSettings } from './settings';
import { ensurePermission, notifierFor } from './reminders/permission';

export function TaskSettingsTab(props: { app: App }) {
  const app = props.app;
  const s = createMemo(() => taskSettings(app));
  const notifier = notifierFor(app);
  const [perm, setPerm] = createSignal(notifier.state());
  const permText = () => {
    if (notifier.kind === 'none') return 'This device cannot show notifications, so reminders appear inside Tessera.';
    if (perm() === 'denied') return 'Notifications are blocked for Tessera in the browser settings, so reminders appear inside Tessera.';
    if (perm() === 'default') return 'Tessera asks for permission the first time you set a reminder.';
    return notifier.kind === 'desktop' ? 'Reminders appear as system notifications with Done and Snooze buttons where the system shows them.' : 'Reminders appear as browser notifications. Click one to open its note.';
  };
  return (
    <div class="settings-section">
      <SettingHeading>Writing tasks</SettingHeading>
      <SettingRow name="Field style" description="How Tessera writes dates and other fields it adds. Fields already in a line keep their style.">
        <Select value={s().format} aria-label="Field style" options={[{ value: 'emoji', label: 'Emoji (📅 2026-12-24)' }, { value: 'dataview', label: 'Inline fields ([due:: 2026-12-24])' }]} onChange={(v) => setTaskSettings(app, { format: v })} />
      </SettingRow>
      <SettingRow name="Add the done date" description="Write today's date when a task with a date, repeat, priority or other field is completed or cancelled.">
        <Toggle value={s().stampDone} label="Add the done date" onChange={(v) => setTaskSettings(app, { stampDone: v })} />
      </SettingRow>
      <SettingRow name="Date plain checklist items too" description="Also add the done date to checklist items that have no task fields.">
        <Toggle value={s().stampPlain} label="Date plain checklist items too" onChange={(v) => setTaskSettings(app, { stampPlain: v })} />
      </SettingRow>
      <SettingRow name="Date suggestions" description="Typing these characters on a task line suggests dates, times, repeats and priorities. Leave empty to turn suggestions off.">
        <TextInput value={s().trigger} aria-label="Date suggestion trigger" placeholder="@" onChange={(v) => setTaskSettings(app, { trigger: v.trim().slice(0, 3) })} />
      </SettingRow>
      <SettingRow name="Show chips in live preview" description="Dates, repeats and priorities show as small labels until the cursor enters the line.">
        <Toggle value={s().chips} label="Show chips in live preview" onChange={(v) => setTaskSettings(app, { chips: v })} />
      </SettingRow>
      <SettingHeading>Repeating tasks</SettingHeading>
      <SettingRow name="Next task goes" description="Completing a repeating task adds its next occurrence on a new line.">
        <Select value={s().placement} aria-label="Next task goes" options={[{ value: 'above', label: 'Above the completed task' }, { value: 'below', label: 'Below the completed task' }]} onChange={(v) => setTaskSettings(app, { placement: v })} />
      </SettingRow>
      <SettingRow name="Skip past dates" description="When a late repeating task is completed, give the next one a date after today instead of the next date in the schedule. Rules that end in &quot;when done&quot; always count from today.">
        <Toggle value={s().skipPast} label="Skip past dates" onChange={(v) => setTaskSettings(app, { skipPast: v })} />
      </SettingRow>
      <SettingHeading>Reminders</SettingHeading>
      <SettingRow name="Reminders" description={<>{permText()} Reminders fire while Tessera is open; ones missed while it was closed collect in a list in the status bar. Nothing is sent over the network.</>}>
        <Toggle value={s().reminders} label="Reminders" onChange={(v) => setTaskSettings(app, { reminders: v })} />
      </SettingRow>
      <SettingRow name="Default time" description="For reminders that name a day without a time.">
        <input type="time" class="tk-settings-time" aria-label="Default reminder time" value={s().defaultTime} onChange={(e) => setTaskSettings(app, { defaultTime: e.currentTarget.value || '09:00' })} />
      </SettingRow>
      <SettingRow name="Remind about every due task" description="Also remind at the default time on the day each open task is due, without a reminder field.">
        <Toggle value={s().remindAllDue} label="Remind about every due task" onChange={(v) => { setTaskSettings(app, { remindAllDue: v }); if (v) void ensurePermission(app).then(() => setPerm(notifier.state())); }} />
      </SettingRow>
      <Show when={notifier.kind !== 'none'}>
        <SettingRow name="Test notification" description="Shows a sample reminder now.">
          <Button onClick={async () => {
            if (notifier.state() === 'default') setPerm(await notifier.request());
            const ok = await notifier.show({ id: 'tessera-test', title: 'Water the rooftop beds', body: 'Due today · Rooftop garden build' });
            if (!ok) app.ui.notice('The system did not show the notification.');
          }}>Send</Button>
        </SettingRow>
      </Show>
    </div>
  );
}
