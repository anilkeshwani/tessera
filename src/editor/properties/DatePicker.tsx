import { createMemo, createSignal, createUniqueId, For, onCleanup, onMount, Show } from 'solid-js';
import type { App } from '@/core/app';
import { Icon } from '@/ui/Icon';
import { Popover, type Anchor } from '@/features/bases/ui/Popover';
import { localeNames, monthOf, monthWeeks, moveFocus, reconcileFocus } from '@/features/panes/calendar/calendarModel';
import { dateFromDay, dayFromDate, ISO_WEEKS } from '@/features/workflow/periodic/periodDates';
import { datePattern, fullDate, isoDate, parseDisplayedDate, parseIsoDate } from './dateFormat';
import './datePicker.css';

export default function DatePicker(props: { app: App; anchor: Anchor; value: unknown; withTime: boolean; onChange: (d: Date | null) => void; onClose: () => void }) {
  onMount(() => {
    const anchor = props.anchor;
    if (!(anchor instanceof HTMLElement)) return;
    const close = (event: MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      props.onClose();
      anchor.focus({ preventScroll: true });
    };
    anchor.addEventListener('click', close, true);
    onCleanup(() => anchor.removeEventListener('click', close, true));
  });
  const value = parseIsoDate(props.value);
  const initialText = fullDate(props.value, props.withTime, props.app.settings.store.editor);
  const start = dayFromDate(value ?? new Date());
  const [month, setMonth] = createSignal(monthOf(start));
  const [cursor, setCursor] = createSignal(start);
  const [text, setText] = createSignal(initialText);
  const [time, setTime] = createSignal(value ? isoDate(value, true).slice(11) : '09:00');
  const [timeChanged, setTimeChanged] = createSignal(false);
  const [error, setError] = createSignal('');
  const errorId = createUniqueId();
  const names = localeNames(undefined, ISO_WEEKS);
  const weeks = createMemo(() => monthWeeks(month(), ISO_WEEKS));
  const selected = value ? dayFromDate(value) : null;
  let grid!: HTMLDivElement;
  const focusDay = () => queueMicrotask(() => grid?.querySelector<HTMLElement>('[tabindex="0"]')?.focus());
  const pick = (day: number) => {
    const d = dateFromDay(day);
    if (props.withTime) {
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time())) return setError('Enter a time as HH:mm.');
      const [h, m] = time().split(':').map(Number);
      d.setHours(h, m);
      if (d.getHours() !== h || d.getMinutes() !== m) return setError('That local time does not exist on this date.');
    }
    props.onChange(d);
  };
  const shiftMonth = (delta: number) => {
    const next = month() + delta;
    setCursor(reconcileFocus({ day: cursor(), onWeek: false }, next, ISO_WEEKS, false, start).day);
    setMonth(next);
  };
  const submit = () => {
    // Display formats can omit stored precision, so an unchanged field must not rewrite it.
    if (text() === initialText && !timeChanged()) return props.onClose();
    if (!text().trim()) return props.onChange(null);
    const date = parseDisplayedDate(text(), props.withTime, props.app.settings.store.editor);
    if (!date) return setError('Enter a valid date in the configured format or ISO format.');
    if (props.withTime && (timeChanged() || /^\d{4}-\d{2}-\d{2}$/.test(text().trim()))) return pick(dayFromDate(date));
    props.onChange(date);
  };
  return <Popover anchor={props.anchor} label="Choose a date" class="pp-datepicker" onClose={props.onClose}>
    <label class="pp-date-label" for={`${errorId}-input`}>{props.withTime ? 'Date and time' : 'Date'}</label>
    <input id={`${errorId}-input`} class="pp-date-input" value={text()} spellcheck={false} data-autofocus
      placeholder={datePattern(props.app.settings.store.editor, props.withTime) || (props.withTime ? 'YYYY-MM-DDTHH:mm' : 'YYYY-MM-DD')}
      aria-label={props.withTime ? 'Date and time' : 'Date'} aria-invalid={!!error()} aria-describedby={error() ? errorId : undefined}
      onInput={(e) => { setText(e.currentTarget.value); setError(''); }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') { e.preventDefault(); submit(); }
        else if (e.key === 'ArrowDown') { e.preventDefault(); focusDay(); }
      }} />
    <Show when={error()}><div class="pp-date-error" id={errorId} role="alert">{error()}</div></Show>
    <div class="pp-cal-head">
      <span class="pp-cal-month" aria-live="polite">{names.monthTitle(month())}</span>
      <button type="button" aria-label="Previous month" onClick={() => shiftMonth(-1)}><Icon name="chevron-left" /></button>
      <button type="button" aria-label="Next month" onClick={() => shiftMonth(1)}><Icon name="chevron-right" /></button>
    </div>
    <div ref={grid} class="pp-cal-grid" role="grid" aria-label={names.monthTitle(month())} onKeyDown={(e) => {
      const next = moveFocus({ day: cursor(), onWeek: false }, e.key, e.shiftKey, ISO_WEEKS, false);
      if (next) {
        e.preventDefault(); e.stopPropagation(); setCursor(next.day); setMonth(monthOf(next.day)); focusDay();
      } else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(cursor()); }
    }}>
      <div class="pp-cal-week" role="row"><For each={names.weekdays}>{(w) => <span role="columnheader" title={w.long}>{w.narrow}</span>}</For></div>
      <For each={weeks()}>{(week) => <div class="pp-cal-week" role="row"><For each={week.days}>{(d) =>
        <button type="button" role="gridcell" class="pp-cal-day" classList={{ 'is-out': !d.inMonth }}
          tabIndex={cursor() === d.day ? 0 : -1} aria-selected={selected === d.day} aria-current={dayFromDate(new Date()) === d.day ? 'date' : undefined}
          aria-label={isoDate(dateFromDay(d.day))} onFocus={() => setCursor(d.day)} onClick={() => pick(d.day)}>{names.dayNumber(d.day)}</button>
      }</For></div>}</For>
    </div>
    <Show when={props.withTime}><label class="pp-cal-time">Time<input class="pp-date-input" type="time" aria-label="Time" value={time()} onInput={(e) => { setTime(e.currentTarget.value); setTimeChanged(true); }} /></label></Show>
    <div class="pp-cal-foot">
      <button type="button" onClick={() => pick(dayFromDate(new Date()))}>Today</button>
      <button type="button" onClick={() => props.onChange(null)}>Clear</button>
      <button type="button" onClick={submit}>Apply</button>
    </div>
  </Popover>;
}
