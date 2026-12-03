import { createMemo, createSignal, For, onMount, Show } from 'solid-js';
import type { App } from '@/core/app';
import { Icon } from '@/ui/primitives';
import { Chip } from './cell';
import type { BaseController } from './controller';
import type { Column, ResultRow } from './engine';
import { Popover, type Anchor } from './ui/Popover';
import { isoDay, p2, parseForType, parseLooseDate, rawText } from './values';
import { CHIP_COLORS, editTessera, optionColor, type ChipColor, type ColumnType } from './viewOptions';

export { isoDay, parseForType, rawText };

/** Writes one frontmatter property through the file manager, which keeps the rest of the file as it was. `undefined` removes it. */
export function writeProperty(app: App, path: string, name: string, value: unknown): Promise<void> {
  return app.files.processFrontmatter(path, (fm) => {
    if (value === undefined) delete fm[name];
    else fm[name] = value;
  });
}

export function rawValue(row: ResultRow, name: string): unknown {
  return row.file.frontmatter()[name];
}

export function isEditable(col: Column, row: ResultRow, type: ColumnType): boolean {
  if (type === 'title') return row.file.rec.ext === 'md';
  return col.kind === 'note' && row.file.rec.ext === 'md' && type !== 'formula' && type !== 'links' && type !== 'file';
}

export interface EditorProps {
  app: App;
  ctl: BaseController;
  row: ResultRow;
  column: Column;
  type: ColumnType;
  anchor: HTMLElement;
  /** Text that replaces the value, when editing started by typing a character. */
  initialText?: string;
  /** `move` is where the cell focus goes next: Tab moves right, Enter moves down. */
  onDone: (move?: 'right' | 'left' | 'down' | null) => void;
}

function useSave(props: EditorProps) {
  let finished = false;
  const done = (move?: 'right' | 'left' | 'down' | null) => {
    if (finished) return;
    finished = true;
    props.onDone(move);
  };
  const save = (value: unknown, move?: 'right' | 'left' | 'down' | null) => {
    if (finished) return;
    finished = true;
    const name = props.column.name;
    const before = rawValue(props.row, name);
    const p = JSON.stringify(before) === JSON.stringify(value) ? Promise.resolve() : writeProperty(props.app, props.row.path, name, value);
    p.catch((e: Error) => props.app.ui.notice(`Could not save "${name}": ${e.message}`, { kind: 'error' })).finally(() => props.onDone(move));
  };
  return { done, save };
}

/** Editor for one cell. Text-like types edit in place; dates and options open a popover. */
export function CellEditor(props: EditorProps) {
  switch (props.type) {
    case 'date':
    case 'datetime': return <DateEditor {...props} />;
    case 'select':
    case 'multiselect':
    case 'tags': return <OptionEditor {...props} />;
    case 'title': return <TitleEditor {...props} />;
    default: return <TextEditor {...props} />;
  }
}

function TextEditor(props: EditorProps) {
  const { done, save } = useSave(props);
  const raw = rawValue(props.row, props.column.name);
  let input!: HTMLInputElement;
  onMount(() => {
    input.focus();
    if (props.initialText !== undefined) input.setSelectionRange(input.value.length, input.value.length);
    else input.select();
  });
  const commit = (move?: 'right' | 'left' | 'down' | null) => {
    const v = parseForType(props.type, input.value);
    if (v === null) {
      props.app.ui.notice(props.type === 'number' ? 'Enter a number' : 'That value does not fit this property', { kind: 'error' });
      return done(null);
    }
    save(v, move);
  };
  return (
    <input
      ref={input}
      class="bs-editor"
      classList={{ 'is-number': props.type === 'number' }}
      type="text"
      inputMode={props.type === 'number' ? 'decimal' : props.type === 'url' ? 'url' : undefined}
      value={props.initialText ?? rawText(raw)}
      spellcheck={false}
      aria-label={`Edit ${props.column.label}`}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
          e.preventDefault();
          commit('down');
        } else if (e.key === 'Escape') {
          e.preventDefault();
          done(null);
        } else if (e.key === 'Tab') {
          e.preventDefault();
          commit(e.shiftKey ? 'left' : 'right');
        }
      }}
      onBlur={() => commit(null)}
      onClick={(e) => e.stopPropagation()}
    />
  );
}

/** Renames the note: the title column edits the file name. */
function TitleEditor(props: EditorProps) {
  let finished = false;
  let input!: HTMLInputElement;
  const rec = props.row.file.rec;
  onMount(() => {
    input.focus();
    input.select();
  });
  const finish = async (commit: boolean, move?: 'right' | 'left' | 'down' | null) => {
    if (finished) return;
    finished = true;
    const name = input.value.trim().replace(/[\\/:]/g, '-');
    if (commit && name && name !== rec.basename) {
      const next = (rec.folder ? `${rec.folder}/` : '') + `${name}.${rec.ext}`;
      if (props.app.vault.get(next)) props.app.ui.notice(`"${name}" already exists`, { kind: 'error' });
      else await props.app.files.rename(rec.path, next).catch((e: Error) => props.app.ui.notice(`Could not rename: ${e.message}`, { kind: 'error' }));
    }
    props.onDone(move);
  };
  return (
    <input
      ref={input}
      class="bs-editor is-title"
      value={props.initialText ?? rec.basename}
      aria-label="Rename note"
      spellcheck={false}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
          e.preventDefault();
          void finish(true, 'down');
        } else if (e.key === 'Escape') {
          e.preventDefault();
          void finish(false, null);
        } else if (e.key === 'Tab') {
          e.preventDefault();
          void finish(true, e.shiftKey ? 'left' : 'right');
        }
      }}
      onBlur={() => void finish(true, null)}
      onClick={(e) => e.stopPropagation()}
    />
  );
}

// ---- dates ----

function DateEditor(props: EditorProps) {
  const { save, done } = useSave(props);
  const raw = rawValue(props.row, props.column.name);
  return (
    <DatePicker
      anchor={props.anchor}
      value={typeof raw === 'string' || raw instanceof Date ? parseLooseDate(String(raw)) : null}
      withTime={props.type === 'datetime'}
      onChange={(d) => save(d === null ? undefined : props.type === 'datetime' ? `${isoDay(d)}T${p2(d.getHours())}:${p2(d.getMinutes())}` : isoDay(d))}
      onClose={() => done(null)}
    />
  );
}

const WEEKDAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
const MONTH_FMT = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' });

/** Month grid with a text field. Arrow keys move the day, Enter picks it, Escape closes. */
export function DatePicker(props: { anchor: Anchor; value: Date | null; withTime: boolean; onChange: (d: Date | null) => void; onClose: () => void }) {
  const start = props.value ?? new Date();
  const [month, setMonth] = createSignal(new Date(start.getFullYear(), start.getMonth(), 1));
  const [cursor, setCursor] = createSignal(new Date(start.getFullYear(), start.getMonth(), start.getDate()));
  const [time, setTime] = createSignal(props.value ? `${p2(props.value.getHours())}:${p2(props.value.getMinutes())}` : '09:00');
  const [text, setText] = createSignal(props.value ? isoDay(props.value) : '');
  let grid!: HTMLDivElement;
  const today = isoDay(new Date());
  const selected = props.value ? isoDay(props.value) : '';

  const days = createMemo(() => {
    const m = month();
    const first = new Date(m.getFullYear(), m.getMonth(), 1);
    const offset = (first.getDay() + 6) % 7;
    return Array.from({ length: 42 }, (_, i) => new Date(m.getFullYear(), m.getMonth(), 1 - offset + i));
  });
  const withTime = (d: Date) => {
    if (!props.withTime) return d;
    const [h, mi] = time().split(':').map(Number);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate(), h || 0, mi || 0);
  };
  const pick = (d: Date) => props.onChange(withTime(d));
  const moveCursor = (delta: number) => {
    const c = cursor();
    const n = new Date(c.getFullYear(), c.getMonth(), c.getDate() + delta);
    setCursor(n);
    if (n.getMonth() !== month().getMonth() || n.getFullYear() !== month().getFullYear()) setMonth(new Date(n.getFullYear(), n.getMonth(), 1));
    queueMicrotask(() => grid.querySelector<HTMLElement>('.is-cursor')?.focus());
  };
  const shiftMonth = (delta: number) => setMonth((m) => new Date(m.getFullYear(), m.getMonth() + delta, 1));

  return (
    <Popover anchor={props.anchor} onClose={props.onClose} label="Choose a date" class="db-datepicker">
      <input
        class="db-input db-date-input"
        value={text()}
        placeholder="YYYY-MM-DD"
        aria-label="Date"
        spellcheck={false}
        onInput={(e) => setText(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            const d = parseLooseDate(text());
            if (d) pick(d);
            else if (!text().trim()) props.onChange(null);
          } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            grid.querySelector<HTMLElement>('.is-cursor')?.focus();
          }
        }}
      />
      <div class="db-cal-head">
        <span class="db-cal-month">{MONTH_FMT.format(month())}</span>
        <button type="button" class="db-icon-btn" aria-label="Previous month" onClick={() => shiftMonth(-1)}>
          <Icon name="chevron-left" size={14} />
        </button>
        <button type="button" class="db-icon-btn" aria-label="Next month" onClick={() => shiftMonth(1)}>
          <Icon name="chevron-right" size={14} />
        </button>
      </div>
      <div
        class="db-cal-grid"
        role="grid"
        ref={grid}
        onKeyDown={(e) => {
          const map: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
          if (e.key in map) {
            e.preventDefault();
            e.stopPropagation();
            moveCursor(map[e.key]);
          } else if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            pick(cursor());
          } else if (e.key === 'PageUp' || e.key === 'PageDown') {
            e.preventDefault();
            shiftMonth(e.key === 'PageUp' ? -1 : 1);
          }
        }}
      >
        <For each={WEEKDAYS}>{(w) => <span class="db-cal-wd" role="columnheader">{w}</span>}</For>
        <For each={days()}>
          {(d) => {
            const key = isoDay(d);
            return (
              <button
                type="button"
                role="gridcell"
                class="db-cal-day"
                classList={{
                  'is-out': d.getMonth() !== month().getMonth(),
                  'is-today': key === today,
                  'is-selected': key === selected,
                  'is-cursor': key === isoDay(cursor()),
                }}
                tabIndex={key === isoDay(cursor()) ? 0 : -1}
                aria-label={key}
                aria-selected={key === selected}
                onClick={() => pick(d)}
              >
                {d.getDate()}
              </button>
            );
          }}
        </For>
      </div>
      <Show when={props.withTime}>
        <label class="db-cal-time">
          <Icon name="clock" size={13} />
          <input class="db-input" type="time" value={time()} aria-label="Time" onInput={(e) => setTime(e.currentTarget.value)} onChange={() => props.value && pick(cursor())} />
        </label>
      </Show>
      <div class="db-cal-foot">
        <button type="button" class="db-btn is-ghost" onClick={() => pick(new Date())}>
          Today
        </button>
        <button type="button" class="db-btn is-ghost" onClick={() => props.onChange(null)}>
          Clear
        </button>
      </div>
    </Popover>
  );
}

// ---- select, multi-select and tags ----

function OptionEditor(props: EditorProps) {
  const { save, done } = useSave(props);
  const raw = rawValue(props.row, props.column.name);
  const multi = props.type !== 'select';
  const initial = Array.isArray(raw) ? raw.map(String) : raw === null || raw === undefined || raw === '' ? [] : [String(raw)];
  return (
    <OptionPicker
      app={props.app}
      ctl={props.ctl}
      anchor={props.anchor}
      column={props.column}
      multi={multi}
      tags={props.type === 'tags'}
      value={initial.map((v) => (props.type === 'tags' ? v.replace(/^#/, '') : v))}
      initialQuery={props.initialText}
      onCommit={(next) => save(multi ? (next.length ? next : undefined) : (next[0] ?? undefined), null)}
      onCancel={() => done(null)}
    />
  );
}

/**
 * Searchable option list with the current values as removable chips. Typing a new value offers
 * to create it; option colors can be changed from each row's menu and apply to every view.
 */
export function OptionPicker(props: {
  app: App;
  ctl: BaseController;
  anchor: Anchor;
  column: Column;
  multi: boolean;
  tags?: boolean;
  value: string[];
  initialQuery?: string;
  onCommit: (values: string[]) => void;
  onCancel: () => void;
}) {
  const [values, setValues] = createSignal<string[]>(props.value);
  const [query, setQuery] = createSignal(props.initialQuery ?? '');
  let committed = false;
  const color = (v: string) => optionColor(props.ctl.view(), props.column.id, v);
  const known = createMemo(() => {
    const fromVault = props.app.metadata.propertyValues(props.column.name).map((v) => (props.tags ? v.replace(/^#/, '') : v));
    const all = [...new Set([...values(), ...fromVault])];
    return all.filter((v) => v !== '');
  });
  const filtered = createMemo(() => {
    const q = query().trim().toLowerCase();
    return known().filter((v) => !q || v.toLowerCase().includes(q)).slice(0, 200);
  });
  const canCreate = () => {
    const q = query().trim();
    return q !== '' && !known().some((v) => v.toLowerCase() === q.toLowerCase());
  };
  const commit = (next: string[]) => {
    if (committed) return;
    committed = true;
    props.onCommit(next);
  };
  const choose = (v: string) => {
    const clean = props.tags ? v.replace(/^#/, '').trim() : v.trim();
    if (!clean) return;
    if (!props.multi) return commit([clean]);
    setValues((l) => (l.includes(clean) ? l.filter((x) => x !== clean) : [...l, clean]));
    setQuery('');
  };
  const setColor = (value: string, c: ChipColor) =>
    props.ctl.edit((d) => {
      for (const v of d.views) editTessera(v, (t) => ((t.optionColors ??= {})[props.column.id] ??= {})[value] = c);
    });
  const colorMenu = (value: string, e: MouseEvent) => {
    e.stopPropagation();
    props.app.ui.menu(
      CHIP_COLORS.map((c) => ({ label: c[0].toUpperCase() + c.slice(1), checked: color(value) === c, onClick: () => setColor(value, c) })),
      e,
    );
  };

  return (
    <Popover
      anchor={props.anchor}
      label={`Choose ${props.column.label}`}
      class="db-option-picker"
      onClose={() => (props.multi && !committed ? commit(values()) : !committed ? (committed = true, props.onCancel()) : undefined)}
    >
      <div class="db-option-field">
        <For each={values()}>{(v) => <Chip label={v} color={color(v)} onRemove={() => setValues((l) => l.filter((x) => x !== v))} />}</For>
        <input
          class="db-option-input"
          data-nav-input
          data-autofocus
          value={query()}
          placeholder={values().length ? '' : props.multi ? 'Search or add options' : 'Search or add an option'}
          aria-label="Search options"
          spellcheck={false}
          onInput={(e) => setQuery(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              const q = query().trim();
              if (q) choose(filtered()[0] && !canCreate() ? filtered()[0] : q);
              else commit(props.multi ? values() : values().slice(0, 1));
            } else if (e.key === 'Backspace' && !query() && values().length) {
              setValues((l) => l.slice(0, -1));
            } else if (e.key === 'Tab') {
              e.preventDefault();
              commit(values());
            }
          }}
        />
      </div>
      <div class="db-pop-sep" />
      <div class="db-pop-caption">{props.multi ? 'Select options' : 'Select an option'}</div>
      <div class="db-option-list" role="listbox" aria-multiselectable={props.multi}>
        <For each={filtered()}>
          {(v) => (
            <div
              class="db-pop-item db-option"
              role="option"
              tabIndex={0}
              aria-selected={values().includes(v)}
              onClick={() => choose(v)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  choose(v);
                }
              }}
            >
              <Icon name="grip-vertical" size={12} class="db-option-grip" />
              <Chip label={v} color={color(v)} />
              <span class="db-spacer" />
              <Show when={values().includes(v)}>
                <Icon name="check" size={14} class="db-option-check" />
              </Show>
              <button type="button" class="db-icon-btn db-option-more" aria-label={`Color of ${v}`} tabIndex={-1} onClick={(e) => colorMenu(v, e)}>
                <Icon name="ellipsis" size={14} />
              </button>
            </div>
          )}
        </For>
        <Show when={canCreate()}>
          <div
            class="db-pop-item db-option is-create"
            role="option"
            tabIndex={0}
            aria-selected={false}
            onClick={() => choose(query())}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                choose(query());
              }
            }}
          >
            <span class="db-muted">Create</span>
            <Chip label={query().trim()} color={color(query().trim())} />
          </div>
        </Show>
        <Show when={!filtered().length && !canCreate()}>
          <div class="db-pop-empty">No options yet. Type to create one.</div>
        </Show>
      </div>
    </Popover>
  );
}
