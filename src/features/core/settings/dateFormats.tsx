import { createEffect, createMemo, createSignal, on, Show } from 'solid-js';
import type { App } from '@/core/app';
import { Select, Toggle } from '@/ui/primitives/controls';
import { DATE_EXAMPLE, DATE_PRESETS, DATE_TIME_PRESETS, fullDate, validateDatePattern } from '@/editor/properties/dateFormat';
import { Pref } from './prefRows';
import './dateFormats.css';

function FormatSetting(props: { app: App; withTime: boolean }) {
  const key = props.withTime ? 'dateTimeFormat' : 'dateFormat';
  const name = props.withTime ? 'Date and time format' : 'Date format';
  const presets = props.withTime ? DATE_TIME_PRESETS : DATE_PRESETS;
  const current = () => props.app.settings.store.editor[key];
  const [custom, setCustom] = createSignal(!presets.includes(current()));
  const [draft, setDraft] = createSignal(current() || (props.withTime ? 'YYYY-MM-DD HH:mm' : 'YYYY-MM-DD'));
  createEffect(on(current, (value) => { if (!value) setCustom(false); }));
  const error = createMemo(() => validateDatePattern(draft(), props.withTime));
  const example = () => fullDate(DATE_EXAMPLE, props.withTime, { ...props.app.settings.store.editor, [key]: custom() ? draft() : current() });
  return <Pref app={props.app} group="editor" key={key} name={name} vertical description="Changes display only. Dates in notes stay in ISO format.">
    <div class="pf-format">
    <div class="pf-format-controls">
    <Select value={custom() ? 'custom' : current()} aria-label={name}
      options={[...presets.map((pattern) => ({ value: pattern, label: pattern ? fullDate(DATE_EXAMPLE, props.withTime, { ...props.app.settings.store.editor, [key]: pattern }) : 'System default' })), { value: 'custom', label: 'Custom' }]}
      onChange={(value) => { setCustom(value === 'custom'); if (value !== 'custom') props.app.settings.set('editor', key, value); }} />
    <Show when={custom()}>
      <input class="text-input" value={draft()} aria-label={`Custom ${name.toLowerCase()}`} aria-invalid={!!error()} spellcheck={false}
        onInput={(e) => { const value = e.currentTarget.value; setDraft(value); if (!validateDatePattern(value, props.withTime)) props.app.settings.set('editor', key, value); }} />
    </Show>
    </div>
    <Show when={custom()}>
      <span class="pf-format-hint">{props.withTime ? 'Use YYYY, MM or MMM, DD and HH:mm.' : 'Use YYYY, MM or MMM and DD.'} Put literal text in [brackets].</span>
      <Show when={error()}><span class="pf-format-error" role="alert">{error()}</span></Show>
    </Show>
    <span class="pf-format-hint" aria-live="polite">{error() && custom() ? 'Enter a valid pattern to see an example.' : `Example: ${example()}`}</span>
    </div>
  </Pref>;
}

export default function DateFormats(props: { app: App }) {
  return <>
    <FormatSetting app={props.app} withTime={false} />
    <FormatSetting app={props.app} withTime />
    <Pref app={props.app} group="editor" key="relativeDates" name="Show relative dates" description="Use today, yesterday and nearby days within a week. Hover to see the full date.">
      <Toggle label="Show relative dates" value={props.app.settings.store.editor.relativeDates} onChange={(v) => props.app.settings.set('editor', 'relativeDates', v)} />
    </Pref>
  </>;
}
