import { batch, createEffect, createMemo, createSignal, createUniqueId, For, Index, on, onCleanup, Show, untrack } from 'solid-js';
import type { App } from '@/core/app';
import { basename, stem } from '@/core/path';
import { watchLayout } from '@/core/skin/layout';
import { Icon } from '@/ui/Icon';
import { IconButton } from '@/ui/primitives/controls';
import { FileLabel } from '../shared/common';
import { appLocale, calendarPrefs, PERIOD_LABEL, periodConfig, weekSystem } from '@/features/workflow/periodic/config';
import { dayFromDate, periodStart, type PeriodKind } from '@/features/workflow/periodic/periodDates';
import { acquireIndex } from '@/features/workflow/periodic/periodicIndex';
import { notePathFor, openPeriodNote, undoCreate } from '@/features/workflow/periodic/periodNotes';
import {
  dotLevel, firstOfMonth, localeNames, monthForFocus, monthIndex, monthOf, monthWeeks, monthYear, moveFocus, msUntilNextDay, quarterOfMonth, reconcileFocus, type Focus,
} from './calendarModel';
import './calendar.css';

/** How many created or edited notes the day panel lists before "Show all". */
const TOUCHED_CAP = 8;
const TOUCHED_MAX = 60;
const TASK_CAP = 6;
const UNDO_MS = 10_000;

interface Pending {
  path: string;
  content: string;
  label: string;
}

export function CalendarPane(props: { app: App }) {
  const app = props.app;
  const uid = createUniqueId();
  const { index, release } = acquireIndex(app);
  onCleanup(release);

  const prefs = createMemo(() => calendarPrefs(app));
  const ws = createMemo(() => weekSystem(app), undefined, { equals: (a, b) => a.firstDay === b.firstDay && a.minDays === b.minDays });
  const names = createMemo(() => localeNames(appLocale(), ws()));
  const enabled = (k: PeriodKind) => periodConfig(app, k).enabled;

  // ---- today, rolling over at midnight and after sleep ----
  const [today, setToday] = createSignal(dayFromDate(new Date()));
  let midnight: ReturnType<typeof setTimeout> | undefined;
  const checkDay = () => {
    clearTimeout(midnight);
    const now = new Date();
    const next = dayFromDate(now);
    const prev = untrack(today);
    if (next !== prev) {
      batch(() => {
        // A view still parked on the old today follows the date; one the user moved stays put.
        if (untrack(focus).day === prev && !untrack(focus).onWeek) setFocus({ day: next, onWeek: false });
        if (untrack(month) === monthOf(prev)) setMonth(monthOf(next));
        setToday(next);
      });
    }
    // Timers stop during sleep, so wake at least hourly to catch a missed midnight.
    midnight = setTimeout(checkDay, Math.min(msUntilNextDay(now), 3_600_000));
  };
  const onVisible = () => document.visibilityState === 'visible' && checkDay();
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('focus', checkDay);
  onCleanup(() => {
    clearTimeout(midnight);
    document.removeEventListener('visibilitychange', onVisible);
    window.removeEventListener('focus', checkDay);
  });

  const [month, setMonth] = createSignal(monthOf(today()));
  const [focus, setFocus] = createSignal<Focus>({ day: today(), onWeek: false });
  checkDay();
  const weeks = createMemo(() => monthWeeks(month(), ws()));
  const weekColumn = () => prefs().weekNumbers;
  // A hidden week column cannot hold the focus.
  // Keeps the grid's tab stop on a shown cell after a month change (midnight included), a new week start or a hidden week column.
  createEffect(
    on([month, ws, weekColumn], ([m, w, col]) => {
      const f = untrack(focus);
      const next = reconcileFocus(f, m, w, col, untrack(today));
      if (next.day !== f.day || next.onWeek !== f.onWeek) setFocus(next);
    }),
  );

  // ---- notes, word counts and the active note ----
  const [metaVersion, setMetaVersion] = createSignal(0);
  let metaTimer: ReturnType<typeof setTimeout> | undefined;
  const offMeta = app.metadata.on('changed', (path) => {
    if (!index.refsOf(path).length || metaTimer) return;
    metaTimer = setTimeout(() => {
      metaTimer = undefined;
      setMetaVersion((v) => v + 1);
    }, 300);
  });
  onCleanup(() => {
    offMeta();
    clearTimeout(metaTimer);
  });
  const noteOf = (kind: PeriodKind, start: number) => (enabled(kind) ? index.noteFor(kind, start) : undefined);
  const words = (path: string | undefined) => {
    metaVersion();
    return path ? app.metadata.getCache(path)?.wordCount : undefined;
  };
  const activeRefs = createMemo(() => index.refsOf(app.workspace.activeFile()));
  const isActive = (kind: PeriodKind, start: number) => activeRefs().some((r) => r.kind === kind && r.start === start);

  // ---- Mosaic: the daily folder's glaze tints the dots while folder colors are on ----
  const [glazeOf, setGlazeOf] = createSignal<((path: string, isFolder?: boolean) => number) | null>(null);
  let glazeToken = 0;
  const unwatch = watchLayout('folderColor', (v) => {
    const my = ++glazeToken;
    if (v !== 'on') return setGlazeOf(null);
    void import('@/features/skin/panes/folderColorState').then((m) => {
      if (my !== glazeToken) return;
      m.useFolderColors(app);
      setGlazeOf(() => m.glazeOf);
    });
  });
  onCleanup(() => {
    ++glazeToken;
    unwatch();
  });
  const glaze = () => {
    const fn = glazeOf();
    const folder = periodConfig(app, 'day').folder;
    return fn && folder ? fn(folder, true) : 0;
  };

  // ---- opening and creating ----
  const [pending, setPending] = createSignal<Pending | null>(null);
  const [message, setMessage] = createSignal('');
  let undoTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(undoTimer));
  const showUndo = (p: Pending | null) => {
    clearTimeout(undoTimer);
    setPending(p);
    if (p) undoTimer = setTimeout(() => setPending(null), UNDO_MS);
  };

  const open = async (kind: PeriodKind, start: number, ev?: MouseEvent | KeyboardEvent) => {
    if (!enabled(kind)) return;
    const target = ev && (ev.metaKey || ev.ctrlKey) ? 'tab' : undefined;
    index.settle();
    const existing = index.noteFor(kind, start);
    const label = PERIOD_LABEL[kind].adjective.toLowerCase();
    if (!existing && prefs().confirmCreate) {
      const path = notePathFor(app, kind, start);
      const ok = await app.ui.confirm({ title: `Create ${label} note?`, message: `${path} does not exist yet.`, confirmLabel: 'Create' });
      if (!ok) return;
    }
    const res = await openPeriodNote(app, kind, start, target ? { target } : {});
    if (res?.created !== null && res?.created !== undefined && !prefs().confirmCreate) showUndo({ path: res.path, content: res.created, label });
  };

  const undo = async () => {
    const p = pending();
    if (!p) return;
    showUndo(null);
    if (await undoCreate(app, p.path, p.content)) {
      setMessage(`Removed ${stem(basename(p.path))}.`);
      setTimeout(() => setMessage(''), 4000);
    }
  };

  // ---- keyboard ----
  let gridEl: HTMLDivElement | undefined;
  const [gridHasFocus, setGridHasFocus] = createSignal(false);
  const cellId = (f: Focus) => `${uid}-${f.onWeek ? 'w' : 'd'}${f.day}`;
  const focusCell = () => queueMicrotask(() => gridEl?.querySelector<HTMLElement>(`[id="${cellId(focus())}"]`)?.focus());

  const onKeyDown = (e: KeyboardEvent) => {
    const f = focus();
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      void (f.onWeek ? open('week', f.day, e) : open('day', f.day, e));
      return;
    }
    if (e.altKey || ((e.metaKey || e.ctrlKey) && e.key !== 'Home' && e.key !== 'End')) return;
    const next = moveFocus(f, e.key, e.shiftKey, ws(), weekColumn());
    if (!next) return;
    e.preventDefault();
    batch(() => {
      setMonth(monthForFocus(month(), next, ws()));
      setFocus(next);
    });
    focusCell();
  };

  // The focus follows through the reconciling effect above.
  const goMonth = (m: number) => setMonth(m);
  const showingToday = () => month() === monthOf(today()) && focus().day === today();
  // The first press brings the calendar back to today; once it shows today, the next one opens today's note.
  const goToday = (ev: MouseEvent) => {
    if (showingToday()) return void open('day', today(), ev);
    batch(() => {
      setMonth(monthOf(today()));
      setFocus({ day: today(), onWeek: false });
    });
  };

  // ---- month and year picker ----
  const [picker, setPicker] = createSignal(false);
  const [pickerYear, setPickerYear] = createSignal(monthYear(month()).y);
  let pickerBtn: HTMLButtonElement | undefined;
  let pickerEl: HTMLDivElement | undefined;
  const openPicker = () => {
    setPickerYear(monthYear(month()).y);
    setPicker(true);
    queueMicrotask(() => pickerEl?.querySelector<HTMLElement>('.cal-pick-month.is-current, .cal-pick-month')?.focus());
  };
  const closePicker = (refocus = true) => {
    setPicker(false);
    if (refocus) pickerBtn?.focus();
  };

  // ---- the selected day's panel ----
  const selectedDay = () => focus().day;
  const selectedNote = () => noteOf('day', selectedDay());
  const tasks = createMemo(() => {
    metaVersion();
    const p = selectedNote();
    const cache = p ? app.metadata.getCache(p) : undefined;
    return cache ? cache.tasks.filter((t) => t.status === ' ') : [];
  });
  const [showAll, setShowAll] = createSignal(false);
  createEffect(on(selectedDay, () => setShowAll(false), { defer: true }));
  const touched = createMemo(() => {
    const own = selectedNote();
    return index.touchedOn(selectedDay()).filter((p) => p !== own);
  });

  const head = () => {
    const m = month();
    const { y } = monthYear(m);
    return { m, y, q: quarterOfMonth(m), monthStart: firstOfMonth(m), quarterStart: periodStart('quarter', firstOfMonth(m), ws()), yearStart: periodStart('year', firstOfMonth(m), ws()) };
  };

  const PeriodButton = (p: { kind: PeriodKind; start: number; text: string; label: string; class: string }) => (
    <Show when={enabled(p.kind)} fallback={<span class={`${p.class} is-plain`}>{p.text}</span>}>
      <button
        type="button"
        class={`cal-period ${p.class}`}
        classList={{ 'has-note': !!noteOf(p.kind, p.start), 'is-active': isActive(p.kind, p.start) }}
        aria-label={`${p.label}, ${PERIOD_LABEL[p.kind].adjective.toLowerCase()} note${noteOf(p.kind, p.start) ? '' : ', not created yet'}`}
        title={noteOf(p.kind, p.start) ? `Open the ${PERIOD_LABEL[p.kind].adjective.toLowerCase()} note` : `Create the ${PERIOD_LABEL[p.kind].adjective.toLowerCase()} note`}
        onClick={(e) => void open(p.kind, p.start, e)}
      >
        {p.text}
      </button>
    </Show>
  );

  return (
    <div class="cal" classList={{ 'has-weeks': weekColumn() }} style={glaze() ? { '--cal-dot-color': `var(--glaze-${glaze()})` } : undefined} data-glaze={glaze() || undefined}>
      <div class="cal-head">
        <div class="cal-titles">
          <PeriodButton kind="month" start={head().monthStart} text={names().monthTitle(head().m)} label={names().monthTitle(head().m)} class="cal-month" />
          <IconButton
            ref={pickerBtn}
            class="cal-pick-toggle"
            icon="chevron-down"
            size={14}
            label="Choose month and year"
            aria-expanded={picker()}
            aria-controls={`${uid}-picker`}
            active={picker()}
            onClick={() => (picker() ? closePicker() : openPicker())}
          />
        </div>
        <div class="cal-nav">
          <IconButton icon="chevron-left" label="Previous month" onClick={() => goMonth(month() - 1)} />
          <IconButton icon="chevron-right" label="Next month" onClick={() => goMonth(month() + 1)} />
        </div>
      </div>
      <div class="cal-strip">
        <PeriodButton kind="year" start={head().yearStart} text={names().year(head().y)} label={names().year(head().y)} class="cal-chip cal-year" />
        <PeriodButton kind="quarter" start={head().quarterStart} text={`Q${head().q}`} label={`Quarter ${head().q}, ${names().year(head().y)}`} class="cal-chip cal-quarter" />
        <button
          type="button"
          class="cal-today"
          classList={{ 'is-here': showingToday() }}
          title={showingToday() && enabled('day') ? "Open today's daily note" : 'Show today'}
          onClick={goToday}
        >
          Today
        </button>
      </div>

      <Show when={picker()}>
        <div
          ref={pickerEl}
          id={`${uid}-picker`}
          class="cal-picker"
          role="dialog"
          aria-label="Choose month and year"
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              closePicker();
            }
          }}
          onFocusOut={(e) => {
            if (!pickerEl?.contains(e.relatedTarget as Node) && e.relatedTarget !== pickerBtn) closePicker(false);
          }}
        >
          <div class="cal-pick-head">
            <IconButton icon="chevron-left" label="Previous year" onClick={() => setPickerYear((y) => y - 1)} />
            <span class="cal-pick-year" aria-live="polite">{names().year(pickerYear())}</span>
            <IconButton icon="chevron-right" label="Next year" onClick={() => setPickerYear((y) => y + 1)} />
          </div>
          <div class="cal-pick-months">
            <For each={names().months}>
              {(name, i) => (
                <button
                  type="button"
                  class="cal-pick-month"
                  classList={{ 'is-current': monthIndex(pickerYear(), i()) === month(), 'is-today': monthIndex(pickerYear(), i()) === monthOf(today()) }}
                  aria-pressed={monthIndex(pickerYear(), i()) === month()}
                  onClick={() => {
                    goMonth(monthIndex(pickerYear(), i()));
                    closePicker();
                  }}
                >
                  {name}
                </button>
              )}
            </For>
          </div>
        </div>
      </Show>

      <div
        ref={gridEl}
        class="cal-grid"
        role="grid"
        aria-label={names().monthTitle(month())}
        aria-describedby={`${uid}-hint`}
        onKeyDown={onKeyDown}
        onFocusIn={() => setGridHasFocus(true)}
        onFocusOut={(e) => !gridEl?.contains(e.relatedTarget as Node) && setGridHasFocus(false)}
        classList={{ 'is-focused': gridHasFocus() }}
      >
        <div class="cal-row cal-row-head" role="row">
          <Show when={weekColumn()}>
            <span class="cal-corner" role="columnheader" aria-label="Week">
              <span aria-hidden="true">{/* Short header so the column stays narrow. */}#</span>
            </span>
          </Show>
          <Index each={names().weekdays}>
            {(d) => (
              <span class="cal-dow" role="columnheader" aria-label={d().long}>
                <abbr title={d().long}>
                  <span class="cal-dow-short">{d().short}</span>
                  <span class="cal-dow-narrow">{d().narrow}</span>
                </abbr>
              </span>
            )}
          </Index>
        </div>
        <Index each={weeks()}>
          {(week) => {
            const wf = () => ({ day: week().start, onWeek: true });
            const weekNote = () => noteOf('week', week().start);
            return (
              <div class="cal-row" role="row">
                <Show when={weekColumn()}>
                  <span
                    id={cellId(wf())}
                    class="cal-week"
                    role="rowheader"
                    tabindex={focus().onWeek && focus().day === week().start ? 0 : -1}
                    classList={{ 'has-note': !!weekNote(), 'is-active': isActive('week', week().start), 'is-focus': focus().onWeek && focus().day === week().start, 'is-off': !enabled('week') }}
                    aria-label={`Week ${week().week}, ${week().weekYear}${enabled('week') ? (weekNote() ? ', has a weekly note' : ', no weekly note') : ''}`}
                    onClick={(e) => {
                      const start = week().start;
                      setFocus({ day: start, onWeek: true });
                      void open('week', start, e);
                    }}
                  >
                    <span class="cal-week-num">{names().number(week().week)}</span>
                    <i class="cal-dot" aria-hidden="true" />
                  </span>
                </Show>
                <Index each={week().days}>
                  {(cell) => {
                    const day = () => cell().day;
                    const note = () => noteOf('day', day());
                    const level = () => dotLevel(!!note(), words(note()));
                    const isFocus = () => !focus().onWeek && focus().day === day();
                    const label = () => {
                      const parts = [names().dayLong(day())];
                      if (day() === today()) parts.push('today');
                      if (enabled('day')) parts.push(note() ? 'has a daily note' : 'no daily note');
                      if (isActive('day', day())) parts.push('open in the editor');
                      return parts.join(', ');
                    };
                    return (
                      <span
                        id={cellId({ day: day(), onWeek: false })}
                        class="cal-day"
                        role="gridcell"
                        tabindex={isFocus() ? 0 : -1}
                        aria-selected={isFocus()}
                        aria-current={day() === today() ? 'date' : undefined}
                        aria-label={label()}
                        data-level={level() || undefined}
                        classList={{
                          'is-outside': !cell().inMonth,
                          'is-today': day() === today(),
                          'is-active': isActive('day', day()),
                          'is-focus': isFocus(),
                          'is-weekend': (cell().col + ws().firstDay) % 7 === 0 || (cell().col + ws().firstDay) % 7 === 6,
                        }}
                        onClick={(e) => {
                          // Read the cell before the month changes: the grid reuses this element for another day.
                          const clicked = day();
                          const inMonth = cell().inMonth;
                          batch(() => {
                            setFocus({ day: clicked, onWeek: false });
                            if (!inMonth) setMonth(monthOf(clicked));
                          });
                          focusCell();
                          void open('day', clicked, e);
                        }}
                      >
                        <span class="cal-num">{names().dayNumber(day())}</span>
                        <i class="cal-dot" aria-hidden="true" />
                      </span>
                    );
                  }}
                </Index>
              </div>
            );
          }}
        </Index>
      </div>
      <p id={`${uid}-hint`} class="cal-sr-only">
        Arrow keys move between days and week numbers, Page Up and Page Down change the month, Home and End go to the ends of the week, and Enter opens the note.
      </p>

      <div class="cal-live" role="status" aria-live="polite">
        <Show when={pending()}>
          {(p) => (
            <div class="cal-undo">
              <Icon name="file-plus" size={14} />
              <span class="cal-undo-text">
                Created <strong>{stem(basename(p().path))}</strong>
              </span>
              <button type="button" class="cal-undo-btn" onClick={() => void undo()}>
                Undo
              </button>
            </div>
          )}
        </Show>
        <Show when={!pending() && message()}>
          <div class="cal-undo is-done">{message()}</div>
        </Show>
      </div>

      <section class="cal-daypanel" aria-label={names().dayLong(selectedDay())}>
        <div class="cal-dayhead">
          <span class="cal-dayname">{names().dayHeading(selectedDay())}</span>
          <Show when={selectedDay() === today()}>
            <span class="cal-badge">Today</span>
          </Show>
        </div>
        <Show when={enabled('day')}>
          <Show
            when={selectedNote()}
            fallback={
              <button type="button" class="cal-item cal-create" onClick={(e) => void open('day', selectedDay(), e)}>
                <Icon name="file-plus" size={14} />
                <span>Create daily note</span>
              </button>
            }
          >
            {(path) => (
              <button type="button" class="cal-item" onClick={(e) => void open('day', selectedDay(), e)}>
                <Icon name="calendar" size={14} />
                <FileLabel path={path()} />
                <Show when={words(path()) !== undefined}>
                  <span class="cal-meta">{names().number(words(path())!)} words</span>
                </Show>
              </button>
            )}
          </Show>
        </Show>
        <Show when={tasks().length}>
          <h3 class="cal-section">
            Open tasks <span class="cal-count">{names().number(tasks().length)}</span>
          </h3>
          <ul class="cal-list">
            <For each={tasks().slice(0, TASK_CAP)}>
              {(t) => (
                <li>
                  <button type="button" class="cal-item cal-task" onClick={() => void app.workspace.openFile(selectedNote()!, { state: { select: { from: t.pos.start, to: t.pos.end } } })}>
                    <span class="cal-check" aria-hidden="true" />
                    <span class="cal-task-text">{t.text.replace(/^\s*[-*+]\s+\[.\]\s*/, '') || 'Untitled task'}</span>
                  </button>
                </li>
              )}
            </For>
          </ul>
          <Show when={tasks().length > TASK_CAP}>
            <button type="button" class="cal-more" onClick={(e) => void open('day', selectedDay(), e)}>
              {names().number(tasks().length - TASK_CAP)} more in the note
            </button>
          </Show>
        </Show>
        <h3 class="cal-section">
          Created or edited <Show when={touched().length}><span class="cal-count">{names().number(touched().length)}</span></Show>
        </h3>
        <Show when={touched().length} fallback={<p class="cal-empty">No other notes were created or last edited on this day.</p>}>
          <ul class="cal-list">
            <For each={touched().slice(0, showAll() ? TOUCHED_MAX : TOUCHED_CAP)}>
              {(p) => (
                <li>
                  <button type="button" class="cal-item" onClick={(e) => void app.workspace.openFile(p, e.metaKey || e.ctrlKey ? { target: 'tab' } : {})}>
                    <Icon name="file-text" size={14} />
                    <FileLabel path={p} />
                  </button>
                </li>
              )}
            </For>
          </ul>
          <Show when={touched().length > TOUCHED_CAP}>
            <button type="button" class="cal-more" aria-expanded={showAll()} onClick={() => setShowAll((v) => !v)}>
              {showAll() ? 'Show fewer' : touched().length > TOUCHED_MAX ? `Show ${TOUCHED_MAX} of ${names().number(touched().length)}` : `Show all ${names().number(touched().length)}`}
            </button>
          </Show>
        </Show>
      </section>
    </div>
  );
}
