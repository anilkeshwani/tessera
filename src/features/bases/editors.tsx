import { createEffect, createMemo, createSignal, For, onMount, Show, Suspense, untrack } from 'solid-js';
import type { App } from '@/core/app';
import { lazyComponent } from '@/ui/lazyComponent';
import { Icon } from '@/ui/primitives';
import { Chip } from './cell';
import type { BaseController } from './controller';
import type { Column, ResultRow } from './engine';
import { Popover, type Anchor } from './ui/Popover';
import { isoDay, p2, parseForType, rawText, rawValue } from './values';
import { CHIP_COLORS, editTessera, optionColor, type ChipColor, type ColumnType } from './viewOptions';

const DatePicker = lazyComponent(() => import('@/editor/properties/DatePicker'));

export { isEditable, isoDay, parseForType, rawText, rawValue } from './values';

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

/**
 * `props.row` updates in place when the database re-evaluates, so an editor cannot assume the value it
 * opened on is still the stored one. An editor writes only after `touch()`: leaving it untouched, by
 * Enter, Tab, blur or closing a picker, never writes, so an outside change to the value is not undone.
 */
function useSave(props: EditorProps) {
  let finished = false;
  let touched = false;
  const touch = () => { touched = true; };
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
    const p = !touched || JSON.stringify(before) === JSON.stringify(value) ? Promise.resolve() : props.ctl.history.write([{ path: props.row.path, values: { [name]: value } }]);
    p.catch((e: Error) => props.app.ui.notice(`Could not save "${name}": ${e.message}`, { kind: 'error' })).finally(() => props.onDone(move));
  };
  return { done, save, touch, touched: () => touched };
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
  const { done, save, touch, touched } = useSave(props);
  const raw = () => rawValue(props.row, props.column.name);
  let input!: HTMLInputElement;
  // Typing a character to start the edit is already an edit.
  if (props.initialText !== undefined) touch();
  onMount(() => {
    input.focus();
    if (props.initialText !== undefined) input.setSelectionRange(input.value.length, input.value.length);
    else input.select();
  });
  // An editor the user has not typed in follows the stored value; one with typed text keeps it.
  createEffect(() => {
    const text = rawText(raw());
    if (touched() || !input || input.value === text) return;
    input.value = text;
    if (document.activeElement === input) input.select();
  });
  const commit = (move?: 'right' | 'left' | 'down' | null) => {
    if (!touched()) return done(move);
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
      value={props.initialText ?? rawText(untrack(raw))}
      onInput={touch}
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
  let typed = props.initialText !== undefined;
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
    if (commit && typed && name && name !== rec.basename) {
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
      onInput={() => { typed = true; }}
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

// The picker keeps the date it opened on. A pick or a clear is the only write, so closing it untouched
// never overwrites a date that changed meanwhile.
function DateEditor(props: EditorProps) {
  const { save, done, touch } = useSave(props);
  const raw = untrack(() => rawValue(props.row, props.column.name));
  return (
    <Suspense><DatePicker
      app={props.app}
      anchor={props.anchor}
      value={raw}
      withTime={props.type === 'datetime'}
      onChange={(d) => { touch(); save(d === null ? undefined : props.type === 'datetime' ? `${isoDay(d)}T${p2(d.getHours())}:${p2(d.getMinutes())}` : isoDay(d)); }}
      onClose={() => done(null)}
    /></Suspense>
  );
}

// ---- select, multi-select and tags ----

function OptionEditor(props: EditorProps) {
  const { save, done, touch } = useSave(props);
  const multi = props.type !== 'select';
  const current = createMemo(() => {
    const raw = rawValue(props.row, props.column.name);
    return (Array.isArray(raw) ? raw.map(String) : raw === null || raw === undefined || raw === '' ? [] : [String(raw)])
      .map((v) => (props.type === 'tags' ? v.replace(/^#/, '') : v));
  }, undefined, { equals: (a, b) => a.length === b.length && a.every((v, i) => v === b[i]) });
  return (
    <OptionPicker
      app={props.app}
      ctl={props.ctl}
      anchor={props.anchor}
      column={props.column}
      multi={multi}
      tags={props.type === 'tags'}
      value={current()}
      initialQuery={props.initialText}
      onCommit={(next, touched) => { if (touched) touch(); save(multi ? (next.length ? next : undefined) : (next[0] ?? undefined), null); }}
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
  /** `touched` is true once the user changed the selection. An untouched commit should not write. */
  onCommit: (values: string[], touched: boolean) => void;
  onCancel: () => void;
}) {
  const [values, setValues] = createSignal<string[]>(props.value);
  const [query, setQuery] = createSignal(props.initialQuery ?? '');
  let committed = false;
  let touched = false;
  // A picker the user has not changed follows the stored value.
  createEffect(() => {
    const value = props.value;
    if (!touched) setValues(value);
  });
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
    props.onCommit(next, touched);
  };
  const choose = (v: string) => {
    const clean = props.tags ? v.replace(/^#/, '').trim() : v.trim();
    if (!clean) return;
    touched = true;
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
        <For each={values()}>{(v) => <Chip label={v} color={color(v)} onRemove={() => { touched = true; setValues((l) => l.filter((x) => x !== v)); }} />}</For>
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
              touched = true;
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
