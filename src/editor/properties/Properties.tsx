import { createEffect, createMemo, createSignal, For, Index, Match, onMount, Show, Switch, type Accessor, type JSX } from 'solid-js';
import { render } from 'solid-js/web';
import type { App } from '@/core/app';
import { propertyTypes } from '@/core/metadata/propertyTypes';
import type { PropertyType } from '@/core/metadata/types';
import type { MenuItem } from '@/ui/api';
import { Icon } from '@/ui/Icon';
import {
  PROPERTY_TYPE_LABELS,
  coerceValue,
  emptyValue,
  inferType,
  isNestedValue,
  parseYamlObject,
  typeIcon,
} from './propertyTypes';

export interface PropertiesProps {
  app: App;
  /** Current frontmatter YAML text without the --- fences. Reactive. */
  yaml: Accessor<string>;
  sourcePath: Accessor<string>;
  /** Apply a mutation to the parsed frontmatter object. The caller writes YAML back to the note. Key order of the object is preserved by the caller. */
  update: (mutator: (fm: Record<string, unknown>) => void) => void;
  readOnly?: boolean;
  /** Receives an imperative handle once mounted. */
  ref?: (h: PropertiesHandle) => void;
}

export interface PropertiesHandle {
  /** Adds an empty property row and focuses its name field. */
  addProperty(): void;
  focusFirst(): void;
}

const MAX_SUGGESTIONS = 8;
const INVALID_TEXT = 'Invalid properties, edit in source mode';
const WIKILINK_RE = /\[\[([^\]|]+)(?:\|([^\]]*))?\]\]/g;

interface Ctx {
  app: App;
  sourcePath: Accessor<string>;
  readOnly: boolean;
  keys: Accessor<string[]>;
  /** Types pinned in this widget only (new and renamed rows), keyed by exact name. */
  overrides: Accessor<Record<string, PropertyType>>;
  setOverride: (name: string, type: PropertyType | null) => void;
  /** Vault-wide type from `.tessera/types.json`, shared with the properties panes. Reactive. */
  sharedType: (name: string) => PropertyType | undefined;
  setSharedType: (name: string, type: PropertyType) => void;
  mutate: (fn: (fm: Record<string, unknown>) => void) => void;
  nameSuggestions: () => string[];
  focusAfterMount: { key: string | null };
}

function toList(value: unknown, type: PropertyType): string[] {
  return coerceValue(value, type) as string[];
}

function textOf(value: unknown): string {
  return coerceValue(value, 'text') as string;
}

function hasKey(keys: string[], name: string): boolean {
  const lower = name.toLowerCase();
  return keys.some(k => k.toLowerCase() === lower);
}

interface AcInputProps {
  class?: string;
  placeholder?: string;
  value?: string;
  /** Candidate completions, read once per focus. */
  items?: () => string[];
  showOnFocus?: boolean;
  autofocus?: boolean;
  clearOnEnter?: boolean;
  /** Fires on Enter and when a suggestion is picked. */
  onEnter: (value: string, el: HTMLInputElement) => void;
  onBlur?: (value: string, el: HTMLInputElement) => void;
  onInput?: (value: string, el: HTMLInputElement) => void;
  onKey?: (e: KeyboardEvent, el: HTMLInputElement) => void;
  ref?: (el: HTMLInputElement) => void;
}

/** Text input with a keyboard-navigable suggestion list. */
function AcInput(p: AcInputProps): JSX.Element {
  let el!: HTMLInputElement;
  let all: string[] | null = null;
  const [list, setList] = createSignal<string[]>([]);
  const [idx, setIdx] = createSignal(-1);

  const refresh = () => {
    if (!p.items) return;
    all ??= p.items();
    const q = el.value.trim().toLowerCase();
    const starts: string[] = [];
    const contains: string[] = [];
    for (const item of all) {
      const l = item.toLowerCase();
      if (l === q) continue;
      if (!q || l.startsWith(q)) starts.push(item);
      else if (l.includes(q)) contains.push(item);
      if (starts.length >= MAX_SUGGESTIONS) break;
    }
    setList([...starts, ...contains].slice(0, MAX_SUGGESTIONS));
    setIdx(-1);
  };
  const close = () => {
    setList([]);
    setIdx(-1);
  };
  const enter = (value: string) => {
    close();
    p.onEnter(value, el);
    if (p.clearOnEnter) el.value = '';
  };
  const pick = (item: string) => {
    el.value = item;
    enter(item);
  };

  createEffect(() => {
    const v = p.value ?? '';
    if (document.activeElement !== el) el.value = v;
  });
  onMount(() => {
    p.ref?.(el);
    if (p.autofocus) queueMicrotask(() => el.focus());
  });

  const onKeyDown = (e: KeyboardEvent) => {
    const n = list().length;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (n === 0) refresh();
      const len = list().length;
      if (len === 0) return;
      e.preventDefault();
      const step = e.key === 'ArrowDown' ? 1 : -1;
      setIdx(i => (i < 0 ? (step > 0 ? 0 : len - 1) : (i + step + len) % len));
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const i = idx();
      if (n > 0 && i >= 0) pick(list()[i]);
      else enter(el.value);
      return;
    }
    if (e.key === 'Escape' && n > 0) {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    p.onKey?.(e, el);
  };

  return (
    <div class="pp-ac">
      <input
        ref={el}
        class={p.class}
        type="text"
        placeholder={p.placeholder}
        spellcheck={false}
        autocomplete="off"
        onFocus={() => {
          all = null;
          if (p.showOnFocus) refresh();
        }}
        onInput={() => {
          refresh();
          p.onInput?.(el.value, el);
        }}
        onBlur={() => {
          close();
          all = null;
          p.onBlur?.(el.value, el);
        }}
        onKeyDown={onKeyDown}
      />
      <Show when={list().length > 0}>
        <ul class="pp-ac-list" role="listbox">
          <For each={list()}>
            {(item, i) => (
              <li
                class="pp-ac-item"
                classList={{ 'pp-ac-active': i() === idx() }}
                role="option"
                aria-selected={i() === idx()}
                onMouseDown={e => {
                  e.preventDefault();
                  pick(item);
                }}
              >
                {item}
              </li>
            )}
          </For>
        </ul>
      </Show>
    </div>
  );
}

interface ValueProps {
  ctx: Ctx;
  name: string;
  value: Accessor<unknown>;
  set: (v: unknown) => void;
}

function WikiText(p: { ctx: Ctx; text: string }): JSX.Element {
  const parts = createMemo(() => {
    const out: (string | { target: string; label: string })[] = [];
    let last = 0;
    for (const m of p.text.matchAll(WIKILINK_RE)) {
      if (m.index > last) out.push(p.text.slice(last, m.index));
      out.push({ target: m[1].trim(), label: (m[2] ?? m[1]).trim() });
      last = m.index + m[0].length;
    }
    if (last < p.text.length) out.push(p.text.slice(last));
    return out;
  });
  return (
    <For each={parts()}>
      {part =>
        typeof part === 'string' ? (
          part
        ) : (
          <a
            class="pp-link"
            href="#"
            onMouseDown={e => {
              // Keeps the surrounding cell from entering edit mode before the click lands.
              e.preventDefault();
              e.stopPropagation();
            }}
            onClick={e => {
              e.preventDefault();
              e.stopPropagation();
              void p.ctx.app.workspace.openLink(part.target, p.ctx.sourcePath());
            }}
          >
            {part.label}
          </a>
        )
      }
    </For>
  );
}

function TextValue(p: ValueProps): JSX.Element {
  const [editing, setEditing] = createSignal(false);
  const text = () => textOf(p.value());
  const hasLink = () => new RegExp(WIKILINK_RE.source).test(text());
  const commit = (v: string) => {
    if (v !== text()) p.set(v);
  };
  const valueItems = () => p.ctx.app.metadata.propertyValues(p.name);
  return (
    <Show
      when={!p.ctx.readOnly && (editing() || !hasLink())}
      fallback={
        <div
          class="pp-text-display"
          tabIndex={p.ctx.readOnly ? undefined : 0}
          onFocus={() => !p.ctx.readOnly && setEditing(true)}
        >
          <WikiText ctx={p.ctx} text={text()} />
        </div>
      }
    >
      <AcInput
        class="pp-input"
        value={text()}
        items={valueItems}
        autofocus={editing()}
        onEnter={(v, el) => {
          commit(v);
          el.blur();
        }}
        onBlur={v => {
          commit(v);
          setEditing(false);
        }}
        onKey={(e, el) => {
          if (e.key === 'Escape') {
            el.value = text();
            el.blur();
          }
        }}
      />
    </Show>
  );
}

function PillValue(p: ValueProps & { type: 'multitext' | 'tags' | 'aliases' }): JSX.Element {
  const values = createMemo(() => toList(p.value(), p.type));
  const items = () => {
    const taken = new Set(values().map(v => v.toLowerCase()));
    let source: string[];
    if (p.type === 'tags') {
      const counts = [...p.ctx.app.metadata.tagCounts()].sort((a, b) => b[1] - a[1]);
      source = counts.map(([t]) => t.replace(/^#/, ''));
    } else if (p.type === 'aliases') {
      source = [];
    } else {
      source = p.ctx.app.metadata.propertyValues(p.name);
    }
    return source.filter(s => !taken.has(s.toLowerCase()));
  };
  const addMany = (raws: string[]) => {
    const next = [...values()];
    for (const raw of raws) {
      const v = toList(raw, p.type)[0];
      if (v && !next.some(x => x.toLowerCase() === v.toLowerCase())) next.push(v);
    }
    if (next.length !== values().length) p.set(next);
  };
  const removeAt = (i: number) => p.set(values().filter((_, j) => j !== i));

  return (
    <div class="pp-pills">
      <Index each={values()}>
        {(v, i) => (
          <span class="pp-pill" classList={{ 'pp-pill-tag': p.type === 'tags' }}>
            <span class="pp-pill-text">
              <WikiText ctx={p.ctx} text={v()} />
            </span>
            <Show when={!p.ctx.readOnly}>
              <button type="button" class="pp-pill-x" aria-label={`Remove ${v()}`} onClick={() => removeAt(i)}>
                <Icon name="x" size={12} />
              </button>
            </Show>
          </span>
        )}
      </Index>
      <Show when={!p.ctx.readOnly}>
        <AcInput
          class="pp-pill-input"
          items={items}
          showOnFocus
          clearOnEnter
          onEnter={v => addMany([v])}
          onBlur={(v, el) => {
            if (v.trim()) addMany([v]);
            el.value = '';
          }}
          onInput={(v, el) => {
            if (!v.includes(',')) return;
            addMany(v.split(','));
            el.value = '';
          }}
          onKey={(e, el) => {
            if (e.key === ',') {
              e.preventDefault();
              addMany([el.value]);
              el.value = '';
            } else if (e.key === 'Backspace' && el.value === '' && values().length > 0) {
              removeAt(values().length - 1);
            }
          }}
        />
      </Show>
    </div>
  );
}

function NumberValue(p: ValueProps): JSX.Element {
  const current = () => coerceValue(p.value(), 'number') as number | null;
  return (
    <input
      class="pp-input"
      type="number"
      step="any"
      disabled={p.ctx.readOnly}
      value={current() ?? ''}
      onChange={e => {
        const raw = e.currentTarget.value;
        const next = raw === '' ? null : Number(raw);
        if (next !== current()) p.set(next);
      }}
    />
  );
}

function CheckboxValue(p: ValueProps): JSX.Element {
  return (
    <input
      class="pp-checkbox"
      type="checkbox"
      disabled={p.ctx.readOnly}
      checked={coerceValue(p.value(), 'checkbox') as boolean}
      onChange={e => p.set(e.currentTarget.checked)}
    />
  );
}

function DateValue(p: ValueProps & { withTime: boolean }): JSX.Element {
  const current = () => (coerceValue(p.value(), p.withTime ? 'datetime' : 'date') as string | null) ?? '';
  return (
    <input
      class="pp-input"
      type={p.withTime ? 'datetime-local' : 'date'}
      disabled={p.ctx.readOnly}
      value={current()}
      onChange={e => {
        const v = e.currentTarget.value;
        if (v !== current()) p.set(v === '' ? null : v);
      }}
    />
  );
}

function Row(p: { ctx: Ctx; name: string; value: Accessor<unknown> }): JSX.Element {
  const { ctx } = p;
  let nameEl: HTMLInputElement | undefined;
  let valueCell!: HTMLDivElement;

  const nested = () => isNestedValue(p.value());
  const type = createMemo<PropertyType>(
    () =>
      ctx.sharedType(p.name) ??
      ctx.overrides()[p.name] ??
      inferType(p.name, p.value(), ctx.app.metadata.propertyNames().get(p.name)?.type),
  );

  const setValue = (v: unknown) => {
    const name = p.name;
    ctx.mutate(fm => {
      if (name in fm) fm[name] = v;
    });
  };
  const remove = () => {
    const name = p.name;
    ctx.setOverride(name, null);
    ctx.mutate(fm => {
      delete fm[name];
    });
  };
  const rename = (raw: string, el: HTMLInputElement) => {
    const next = raw.trim();
    const old = p.name;
    if (!next || next === old) {
      el.value = old;
      return;
    }
    if (hasKey(ctx.keys().filter(k => k !== old), next)) {
      ctx.app.ui.notice(`A property named "${next}" already exists`, { kind: 'error' });
      el.value = old;
      return;
    }
    const override = ctx.overrides()[old];
    ctx.setOverride(old, null);
    if (override) ctx.setOverride(next, override);
    ctx.mutate(fm => {
      if (!(old in fm)) return;
      const entries = Object.entries(fm);
      for (const k of Object.keys(fm)) delete fm[k];
      for (const [k, v] of entries) fm[k === old ? next : k] = v;
    });
  };
  const changeType = (next: PropertyType) => {
    const name = p.name;
    ctx.setOverride(name, next);
    ctx.setSharedType(name, next);
    ctx.mutate(fm => {
      if (name in fm) fm[name] = coerceValue(fm[name], next);
    });
  };
  const typeChoices = (): PropertyType[] => {
    const base: PropertyType[] = ['text', 'multitext', 'number', 'checkbox', 'date', 'datetime'];
    const lower = p.name.toLowerCase();
    if (lower === 'tags') base.push('tags');
    if (lower === 'aliases') base.push('aliases');
    return base;
  };
  const openMenu = (e: MouseEvent) => {
    const items: MenuItem[] = [];
    if (!nested()) {
      items.push({
        label: 'Property type',
        icon: typeIcon(type()),
        submenu: typeChoices().map(t => ({
          label: PROPERTY_TYPE_LABELS[t],
          icon: typeIcon(t),
          checked: t === type(),
          onClick: () => changeType(t),
        })),
      });
    }
    items.push({
      label: 'Rename',
      icon: 'pencil',
      onClick: () =>
        queueMicrotask(() => {
          nameEl?.focus();
          nameEl?.select();
        }),
    });
    items.push({ label: 'Remove', icon: 'trash-2', danger: true, onClick: remove });
    ctx.app.ui.menu(items, e);
  };

  onMount(() => {
    if (ctx.focusAfterMount.key !== p.name) return;
    ctx.focusAfterMount.key = null;
    queueMicrotask(() => valueCell.querySelector<HTMLElement>('input, [tabindex]')?.focus());
  });

  const vp = (): ValueProps => ({ ctx, name: p.name, value: p.value, set: setValue });

  return (
    <div class="pp-row" classList={{ 'pp-row-invalid': nested() }}>
      <Show
        when={!ctx.readOnly}
        fallback={
          <span class="pp-type">
            <Icon name={typeIcon(type())} size={14} />
          </span>
        }
      >
        <button type="button" class="pp-type" aria-label={`Property type for ${p.name}`} onClick={openMenu}>
          <Icon name={typeIcon(type())} size={14} />
        </button>
      </Show>
      <Show when={!ctx.readOnly} fallback={<span class="pp-name pp-name-static">{p.name}</span>}>
        <AcInput
          class="pp-name"
          value={p.name}
          items={ctx.nameSuggestions}
          ref={el => (nameEl = el)}
          onEnter={(v, el) => {
            rename(v, el);
            el.blur();
          }}
          onBlur={(v, el) => rename(v, el)}
          onKey={(e, el) => {
            if (e.key === 'Escape') {
              el.value = p.name;
              el.blur();
            }
          }}
        />
      </Show>
      <div class="pp-value-cell" ref={valueCell}>
        <Show when={!nested()} fallback={<span class="pp-invalid">{INVALID_TEXT}</span>}>
          <Switch>
            <Match when={type() === 'text'}>
              <TextValue {...vp()} />
            </Match>
            <Match when={type() === 'multitext' || type() === 'tags' || type() === 'aliases'}>
              <PillValue {...vp()} type={type() as 'multitext' | 'tags' | 'aliases'} />
            </Match>
            <Match when={type() === 'number'}>
              <NumberValue {...vp()} />
            </Match>
            <Match when={type() === 'checkbox'}>
              <CheckboxValue {...vp()} />
            </Match>
            <Match when={type() === 'date'}>
              <DateValue {...vp()} withTime={false} />
            </Match>
            <Match when={type() === 'datetime'}>
              <DateValue {...vp()} withTime />
            </Match>
          </Switch>
        </Show>
      </div>
    </div>
  );
}

function DraftRow(p: { ctx: Ctx; onDone: () => void }): JSX.Element {
  const { ctx } = p;
  let done = false;
  const finish = (raw: string) => {
    if (done) return;
    const name = raw.trim();
    if (!name) {
      done = true;
      p.onDone();
      return;
    }
    if (hasKey(ctx.keys(), name)) {
      ctx.app.ui.notice(`A property named "${name}" already exists`, { kind: 'error' });
      done = true;
      p.onDone();
      return;
    }
    done = true;
    const known = ctx.app.metadata.propertyNames().get(name)?.type;
    const type = inferType(name, null, known);
    ctx.setOverride(name, type);
    ctx.focusAfterMount.key = name;
    ctx.mutate(fm => {
      if (!(name in fm)) fm[name] = emptyValue(type);
    });
    p.onDone();
  };
  return (
    <div class="pp-row">
      <span class="pp-type">
        <Icon name="text" size={14} />
      </span>
      <AcInput
        class="pp-name"
        placeholder="Property name"
        items={ctx.nameSuggestions}
        showOnFocus
        autofocus
        onEnter={v => finish(v)}
        onBlur={v => finish(v)}
        onKey={(e, el) => {
          if (e.key === 'Escape') {
            el.value = '';
            el.blur();
          }
        }}
      />
      <div class="pp-value-cell" />
    </div>
  );
}

export function Properties(props: PropertiesProps): JSX.Element {
  let root!: HTMLDivElement;
  const [collapsed, setCollapsed] = createSignal(false);
  const [draft, setDraft] = createSignal(false);
  const [overrides, setOverrides] = createSignal<Record<string, PropertyType>>({});
  const shared = propertyTypes(props.app);

  const parsed = createMemo(() => parseYamlObject(props.yaml()));
  const keys = createMemo<string[]>(() => Object.keys(parsed().data ?? {}), [], {
    equals: (a, b) => a.length === b.length && a.every((k, i) => k === b[i]),
  });

  const ctx: Ctx = {
    app: props.app,
    sourcePath: props.sourcePath,
    readOnly: !!props.readOnly,
    keys,
    overrides,
    sharedType: name => shared.get(name),
    setSharedType: (name, type) => void shared.set(name, type),
    setOverride: (name, type) =>
      setOverrides(prev => {
        const next = { ...prev };
        if (type) next[name] = type;
        else delete next[name];
        return next;
      }),
    mutate: fn => {
      if (!props.readOnly) props.update(fn);
    },
    nameSuggestions: () => {
      const taken = keys().map(k => k.toLowerCase());
      return [...props.app.metadata.propertyNames()]
        .sort((a, b) => b[1].count - a[1].count)
        .map(([name]) => name)
        .filter(name => !taken.includes(name.toLowerCase()));
    },
    focusAfterMount: { key: null },
  };

  const handle: PropertiesHandle = {
    addProperty() {
      if (props.readOnly || parsed().error) return;
      setCollapsed(false);
      setDraft(true);
    },
    focusFirst() {
      setCollapsed(false);
      queueMicrotask(() => root.querySelector<HTMLElement>('.pp-row input, .pp-row button, .pp-add')?.focus());
    },
  };
  props.ref?.(handle);

  return (
    <div class="pp" classList={{ 'pp-readonly': !!props.readOnly }} ref={root}>
      <button
        type="button"
        class="pp-header"
        aria-expanded={!collapsed()}
        onClick={() => setCollapsed(c => !c)}
      >
        <Icon name={collapsed() ? 'chevron-right' : 'chevron-down'} size={14} />
        <span>Properties</span>
      </button>
      <Show when={!collapsed()}>
        <Show
          when={!parsed().error}
          fallback={
            <div class="pp-error" title={parsed().error ?? undefined}>
              {INVALID_TEXT}
            </div>
          }
        >
          <div class="pp-rows">
            <For each={keys()}>{name => <Row ctx={ctx} name={name} value={() => parsed().data?.[name]} />}</For>
            <Show when={draft()}>
              <DraftRow ctx={ctx} onDone={() => setDraft(false)} />
            </Show>
          </div>
          <Show when={!props.readOnly && !draft()}>
            <button type="button" class="pp-add" onClick={() => handle.addProperty()}>
              <Icon name="plus" size={14} />
              <span>Add property</span>
            </button>
          </Show>
        </Show>
      </Show>
    </div>
  );
}

/** Renders into a plain element (used inside a CodeMirror widget). Returns dispose. */
export function mountProperties(el: HTMLElement, props: PropertiesProps): () => void {
  return render(() => <Properties {...props} />, el);
}
