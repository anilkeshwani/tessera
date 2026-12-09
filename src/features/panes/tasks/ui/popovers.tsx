import { createMemo, createSignal, For, Show, type JSX } from 'solid-js';
import { render } from 'solid-js/web';
import { Popover, type Anchor } from '@/features/bases/ui/Popover';
import { addMonths, dayOf, daysInMonth, formatClock, formatDay, parseClock, weekday, weekStart, ymd, MONTH_NAMES } from '../model/days';
import { parseRule, ruleLabel, ruleText } from '../model/recurrence';
import { STATUSES } from '../model/status';
import { dayLabel } from '../model/query';
import { parseWhen } from '../model/when';
import '../tasks.css';

/** Renders a popover into the body; `close` unmounts it. */
export function mountPopover(make: (close: () => void) => JSX.Element, onClosed?: () => void): () => void {
  const host = document.createElement('div');
  document.body.append(host);
  let dispose = () => {};
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    queueMicrotask(() => {
      dispose();
      host.remove();
      onClosed?.();
    });
  };
  dispose = render(() => make(close), host);
  return close;
}

export interface DateChoice {
  /** The new day, or null to clear it; undefined leaves it. */
  day?: number | null;
  /** Reminder time in minutes, or null to remove the reminder; undefined leaves it. */
  time?: number | null;
  /** Repeat rule text, or null to stop repeating; undefined leaves it. */
  repeat?: string | null;
}

const REPEATS: [string, string][] = [
  ['', 'Never'], ['every day', 'Daily'], ['every weekday', 'Weekdays'], ['every week', 'Weekly'], ['every 2 weeks', 'Every 2 weeks'],
  ['every month', 'Monthly'], ['every year', 'Yearly'],
];
const SHORT_WEEKDAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];

/**
 * The task date picker: a phrase field ("fri 9am", "in 3 days", "every week"), quick days, a month
 * grid, a reminder time and a repeat rule. Changes apply on a pick or on Enter in the phrase field.
 */
export function TaskDatePopover(props: {
  anchor: Anchor;
  today: number;
  label?: string;
  day?: number;
  time?: number;
  repeat?: string;
  onApply: (c: DateChoice) => void;
  onClose: () => void;
}) {
  const [phrase, setPhrase] = createSignal('');
  const [month, setMonth] = createSignal(props.day ?? props.today);
  const [time, setTime] = createSignal(props.time !== undefined ? formatClock(props.time) : '');
  const parsed = createMemo(() => {
    const p = phrase().trim();
    if (!p) return null;
    const rule = /^(every|daily|weekly|monthly|yearly)\b/i.test(p) ? parseRule(p) : null;
    if (rule) return { rule };
    const w = parseWhen(p, props.today);
    return w ? { when: w } : undefined;
  });
  const cells = createMemo(() => {
    const { y, m } = ymd(month());
    const first = dayOf(y, m, 1);
    const start = weekStart(first);
    const end = dayOf(y, m, daysInMonth(y, m));
    const out: number[] = [];
    for (let d = start; d <= end || weekday(d) !== 1; d++) out.push(d);
    return { y, m, days: out };
  });
  const pick = (c: DateChoice) => {
    const t = parseClock(time());
    // Only a time the user changed is sent, so a reminder's other parts are left as written.
    const typed = t ?? (props.time !== undefined && time() === '' ? null : undefined);
    const withTime = c.time !== undefined ? c : { ...c, time: typed === props.time ? undefined : typed };
    props.onApply(withTime);
    props.onClose();
  };
  const applyPhrase = () => {
    const p = parsed();
    if (!p) return;
    if (p.rule) pick({ repeat: ruleText(p.rule), day: props.day === undefined ? props.today : undefined });
    else if (p.when) pick({ day: p.when.day, time: p.when.time });
  };
  const quick: [string, () => number | null][] = [
    ['Today', () => props.today],
    ['Tomorrow', () => props.today + 1],
    ['Weekend', () => props.today + ((6 - weekday(props.today) + 7) % 7)],
    ['Next week', () => weekStart(props.today) + 7],
  ];
  return (
    <Popover anchor={props.anchor} label={props.label ?? 'Task date'} class="tk-pop tk-date-pop" onClose={props.onClose}>
      <input class="tk-phrase" type="text" data-autofocus placeholder="fri 9am, in 3 days, every week" aria-label="Type a date or a repeat rule"
        value={phrase()} onInput={(e) => setPhrase(e.currentTarget.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); applyPhrase(); } }} />
      <div class="tk-phrase-hint" aria-live="polite">
        <Show when={phrase().trim()} fallback={<span>{props.day !== undefined ? `Due ${dayLabel(props.day, props.today, true)}` : 'No date'}{props.repeat ? ` · ${props.repeat}` : ''}</span>}>
          <Show when={parsed()} fallback={<span class="is-muted">Keep typing: a day, a time or "every …"</span>}>
            {(p) => <span>{p().rule ? `Repeats: ${ruleLabel(p().rule!)}` : `${dayLabel(p().when!.day, props.today, true)}${p().when!.time !== undefined ? ` at ${formatClock(p().when!.time!)}` : ''}`}<kbd>Enter</kbd></span>}
          </Show>
        </Show>
      </div>
      <div class="tk-quick" role="group" aria-label="Quick dates">
        <For each={quick}>{([label, day]) => <button type="button" onClick={() => pick({ day: day() })}>{label}</button>}</For>
      </div>
      <div class="tk-cal" role="grid" aria-label={`${MONTH_NAMES[cells().m - 1]} ${cells().y}`}>
        <div class="tk-cal-head">
          <span class="tk-cal-title">{MONTH_NAMES[cells().m - 1][0].toUpperCase() + MONTH_NAMES[cells().m - 1].slice(1)} {cells().y}</span>
          <button type="button" class="tk-cal-nav" aria-label="Previous month" onClick={() => setMonth(addMonths(month(), -1))}>‹</button>
          <button type="button" class="tk-cal-nav" aria-label="Next month" onClick={() => setMonth(addMonths(month(), 1))}>›</button>
        </div>
        <div class="tk-cal-grid">
          <For each={SHORT_WEEKDAYS}>{(d) => <span class="tk-cal-wd" role="columnheader">{d}</span>}</For>
          <For each={cells().days}>{(d) => (
            <button type="button" class="tk-cal-day" role="gridcell" classList={{ 'is-out': ymd(d).m !== cells().m, 'is-past': d < props.today }}
              aria-current={d === props.today ? 'date' : undefined} aria-selected={d === props.day} aria-label={formatDay(d)}
              onClick={() => pick({ day: d })}>{ymd(d).d}</button>
          )}</For>
        </div>
      </div>
      <div class="tk-date-foot">
        <label class="tk-field"><span>Remind</span>
          <input type="time" value={time()} aria-label="Reminder time" onInput={(e) => setTime(e.currentTarget.value)}
            onChange={() => { if (props.day !== undefined) pick({ day: props.day }); }} />
        </label>
        <label class="tk-field"><span>Repeat</span>
          <select aria-label="Repeat" value={REPEATS.some(([v]) => v === (props.repeat ?? '')) ? props.repeat ?? '' : 'custom'}
            onChange={(e) => { const v = e.currentTarget.value; if (v !== 'custom') pick({ repeat: v || null, day: props.day === undefined && v ? props.today : undefined }); }}>
            <For each={REPEATS}>{([v, l]) => <option value={v}>{l}</option>}</For>
            <Show when={props.repeat && !REPEATS.some(([v]) => v === props.repeat)}><option value="custom">{props.repeat}</option></Show>
          </select>
        </label>
        <button type="button" class="tk-clear" onClick={() => pick({ day: null, time: null })}>Clear</button>
      </div>
    </Popover>
  );
}

/** A small menu of statuses, drawn with the theme's own checkbox styles. */
export function StatusPopover(props: { anchor: Anchor; current: string; onPick: (status: string) => void; onClose: () => void }) {
  return (
    <Popover anchor={props.anchor} label="Task status" class="tk-pop tk-status-pop" onClose={props.onClose}>
      <For each={STATUSES}>{(s) => (
        <button type="button" role="menuitem" class="tk-status-item" aria-checked={s.char === props.current || (s.char === 'x' && props.current === 'X')}
          data-autofocus={s.char === props.current ? '' : undefined}
          onClick={() => { props.onPick(s.char); props.onClose(); }}>
          <input type="checkbox" class="task-list-item-checkbox tk-status-box" data-task={s.char} checked={s.char !== ' '} tabIndex={-1} aria-hidden="true" disabled />
          <span class="tk-status-name">{s.name}</span>
          <kbd class="tk-status-char">{s.char === ' ' ? '␣' : s.char}</kbd>
        </button>
      )}</For>
    </Popover>
  );
}

export function openDatePopover(opts: Omit<Parameters<typeof TaskDatePopover>[0], 'onClose'>, onClosed?: () => void): () => void {
  return mountPopover((close) => <TaskDatePopover {...opts} onClose={close} />, onClosed);
}

export function openStatusPopover(anchor: Anchor, current: string, onPick: (s: string) => void, onClosed?: () => void): () => void {
  return mountPopover((close) => <StatusPopover anchor={anchor} current={current} onPick={onPick} onClose={close} />, onClosed);
}
