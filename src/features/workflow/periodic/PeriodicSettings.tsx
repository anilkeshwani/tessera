import { createMemo, createSignal, For, onCleanup, Show, type JSX } from 'solid-js';
import type { App } from '@/core/app';
import { normalizePath } from '@/core/path';
import { Select, SettingHeading, SettingRow, TextInput, Toggle } from '@/ui/primitives/controls';
import '@/features/panes/calendar/calendar.css';
import {
  appLocale, calendarPrefs, DEFAULT_FORMATS, naming, PERIOD_LABEL, periodConfig, periodNotePath, setCalendarPrefs, setPeriodSetting, weekSystem,
  type CalendarPrefs,
} from './config';
import { checkFormat } from './periodFormat';
import { localeWeekSystem, PERIOD_KINDS, type PeriodKind } from './periodDates';
import { acquireIndex } from './periodicIndex';
import { currentStart, notePathFor } from './periodNotes';

const THIS: Record<PeriodKind, string> = { day: 'Today', week: 'This week', month: 'This month', quarter: 'This quarter', year: 'This year' };
const FOLDER_ILLEGAL = /[\\:*?"<>|]/;
const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function FormatRow(props: { app: App; kind: PeriodKind }) {
  const app = props.app;
  const kind = props.kind;
  const [draft, setDraft] = createSignal(periodConfig(app, kind).format);
  const check = createMemo(() => checkFormat(kind, draft().trim() || DEFAULT_FORMATS[kind], weekSystem(app)));
  const example = createMemo(() => {
    if (check().level === 'error') return null;
    const cfg = { ...periodConfig(app, kind), format: draft().trim() };
    // The saved format, through the same path code the commands use; a draft that is not saved yet, directly.
    return cfg.format === periodConfig(app, kind).format ? notePathFor(app, kind, currentStart(app, kind)) : periodNotePath(naming(cfg, weekSystem(app)), currentStart(app, kind));
  });
  const onInput = (v: string) => {
    setDraft(v);
    if (checkFormat(kind, v.trim() || DEFAULT_FORMATS[kind], weekSystem(app)).level !== 'error') setPeriodSetting(app, kind, 'format', v.trim());
  };
  const id = `cal-format-status-${kind}`;
  return (
    <SettingRow
      name="File name format"
      description={
        <>
          Date tokens such as YYYY, MM, DD, Q, gggg and ww; text in [brackets] stays as written; "/" makes folders.{' '}
          <span id={id} class="cal-format-status" classList={{ 'is-error': check().level === 'error', 'is-warning': check().level === 'warning' }} role="status">
            <Show when={check().level === 'error'} fallback={<>{THIS[kind]}: <code class="wf-preview">{example()}</code>{check().message ? ` ${check().message}` : ''}</>}>
              Not saved: {check().message}
            </Show>
          </span>
        </>
      }
    >
      <TextInput class="cal-format-input" value={draft()} placeholder={DEFAULT_FORMATS[kind]} live onChange={onInput} aria-label={`${PERIOD_LABEL[kind].adjective} note file name format`} />
    </SettingRow>
  );
}

function FolderRow(props: { app: App; kind: PeriodKind }) {
  const [error, setError] = createSignal('');
  const noun = PERIOD_LABEL[props.kind].adjective.toLowerCase();
  const save = (v: string) => {
    const folder = normalizePath(v.trim().replace(/^\/+|\/+$/g, ''));
    if (FOLDER_ILLEGAL.test(folder) || folder.split('/').some((s) => s === '.' || s === '..')) {
      setError(`Not saved: a folder name cannot contain \\ : * ? " < > | or be "." or "..".`);
      return;
    }
    setError('');
    setPeriodSetting(props.app, props.kind, 'folder', folder);
  };
  return (
    <SettingRow name="Folder" description={<>Where new {noun} notes go and where the calendar looks for them. <Show when={error()}><span class="cal-format-status is-error" role="status">{error()}</span></Show></>}>
      <TextInput value={periodConfig(props.app, props.kind).folder} placeholder="Vault root" onChange={save} aria-label={`${PERIOD_LABEL[props.kind].adjective} notes folder`} />
    </SettingRow>
  );
}

function PeriodSection(props: { app: App; kind: PeriodKind; count: () => number; children?: JSX.Element }) {
  const app = props.app;
  const kind = props.kind;
  const { adjective } = PERIOD_LABEL[kind];
  const cfg = () => periodConfig(app, kind);
  const found = () => {
    const n = props.count();
    return n === 0 ? `No ${adjective.toLowerCase()} notes match these settings yet.` : n === 1 ? `1 ${adjective.toLowerCase()} note matches these settings.` : `${n} ${adjective.toLowerCase()} notes match these settings.`;
  };
  return (
    <>
      <SettingHeading>{adjective} notes</SettingHeading>
      <SettingRow name={`Use ${adjective.toLowerCase()} notes`} description={cfg().enabled ? found() : `Off: commands and calendar clicks for ${adjective.toLowerCase()} notes do nothing.`}>
        <Toggle value={cfg().enabled} onChange={(v) => setPeriodSetting(app, kind, 'enabled', v)} label={`Use ${adjective.toLowerCase()} notes`} />
      </SettingRow>
      <Show when={cfg().enabled}>
        <FolderRow app={app} kind={kind} />
        <FormatRow app={app} kind={kind} />
        <SettingRow name="Template" description={`Note whose text fills a new ${adjective.toLowerCase()} note.`}>
          <TextInput value={cfg().template} placeholder={`Example: Templates/${adjective}`} onChange={(v) => setPeriodSetting(app, kind, 'template', normalizePath(v.trim()))} aria-label={`${adjective} note template`} />
        </SettingRow>
        {props.children}
      </Show>
    </>
  );
}

/** The "Periodic notes" settings tab: calendar preferences, then one section per period. */
export function PeriodicSettings(props: { app: App }) {
  const app = props.app;
  const s = app.settings;
  const { index, release } = acquireIndex(app);
  onCleanup(release);
  const prefs = () => calendarPrefs(app);
  const setPrefs = (patch: Partial<CalendarPrefs>) => setCalendarPrefs(app, patch);
  const localeHint = () => {
    const ws = localeWeekSystem(appLocale());
    return ws ? `Follow locale (${WEEKDAY_NAMES[ws.firstDay]})` : 'Follow locale';
  };
  const count = (kind: PeriodKind) => () => [...index.starts(kind)].length;
  return (
    <div class="settings-tab cal-settings">
      <p class="cal-settings-intro">
        Each period's note lives in its folder under a name made from its format. Changing a folder or a format never renames or moves notes: it only changes where Tessera looks for notes and where it creates new ones. Move existing notes yourself if the calendar should keep finding them.
      </p>
      <SettingHeading>Calendar</SettingHeading>
      <SettingRow name="Week starts on" description="Sets the calendar's first column and how ww and gggg number weeks. Monday weeks follow ISO 8601; Sunday and Saturday weeks count the week that holds January 1 as week 1.">
        <Select
          value={prefs().weekStart}
          aria-label="Week starts on"
          options={[
            { value: 'monday', label: 'Monday (ISO 8601)' },
            { value: 'sunday', label: 'Sunday' },
            { value: 'saturday', label: 'Saturday' },
            { value: 'locale', label: localeHint() },
          ]}
          onChange={(v) => setPrefs({ weekStart: v })}
        />
      </SettingRow>
      <SettingRow name="Show week numbers" description="A column of week numbers; click one to open that week's note.">
        <Toggle value={prefs().weekNumbers} onChange={(v) => setPrefs({ weekNumbers: v })} label="Show week numbers" />
      </SettingRow>
      <SettingRow name="Ask before creating a note" description="When off, a click on an empty day creates its note right away and offers to undo.">
        <Toggle value={prefs().confirmCreate} onChange={(v) => setPrefs({ confirmCreate: v })} label="Ask before creating a note" />
      </SettingRow>
      <For each={PERIOD_KINDS}>
        {(kind) => (
          <PeriodSection app={app} kind={kind} count={count(kind)}>
            <Show when={kind === 'day'}>
              <SettingRow name="Open daily note on startup">
                <Toggle value={s.store.dailyNotes.openOnStartup} onChange={(v) => s.set('dailyNotes', 'openOnStartup', v)} label="Open daily note on startup" />
              </SettingRow>
            </Show>
          </PeriodSection>
        )}
      </For>
      <SettingHeading>Template variables</SettingHeading>
      <SettingRow
        name="In periodic note templates"
        description={
          <>
            {'{{title}}'}, {'{{time}}'} and {'{{date}}'} (the period's first day), {'{{start:FORMAT}}'} and {'{{end:FORMAT}}'} for its first and last day,{' '}
            {'{{monday:FORMAT}}'} through {'{{sunday:FORMAT}}'} for the days of its week, and {'{{previous}}'} and {'{{next}}'} for the names of the neighboring notes, for links such as [[{'{{previous}}'}]].
          </>
        }
      />
    </div>
  );
}

