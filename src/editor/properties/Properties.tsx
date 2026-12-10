import { createEffect, createMemo, createSignal, createUniqueId, For, Index, Match, onCleanup, onMount, Show, Suspense, Switch, untrack, type Accessor, type JSX } from 'solid-js';
import { render } from 'solid-js/web';
import type { App } from '@/core/app';
import { propertyTypes } from '@/core/metadata/propertyTypes';
import type { PropertyType } from '@/core/metadata/types';
import type { MenuItem } from '@/ui/api';
import { Icon } from '@/ui/Icon';
import { lazyComponent } from '@/ui/lazyComponent';
import { watchOverflow } from './overflowFade';
import { propertiesCollapsed, rememberProperties } from './propertyDisplayState';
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
  /** Rows only: no "Properties" header and no "Add property" button (for hosts with their own). */
  embedded?: boolean;
  document?: boolean;
  onEscape?: () => void;
  /** Receives an imperative handle once mounted. */
  ref?: (h: PropertiesHandle) => void;
}

export interface PropertiesHandle {
  /** Adds an empty property row and focuses its name field. */
  addProperty(): void;
  focusFirst(): void;
  toggle(): void;
}

const MAX_SUGGESTIONS = 8;
const INVALID_TEXT = 'Invalid properties, edit in source mode';
const WIKILINK_RE = /\[\[([^\]|]+)(?:\|([^\]]*))?\]\]/g;

export interface Ctx {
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
  /** The parsed frontmatter, for nested rows that read their value by path. */
  data: Accessor<Record<string, unknown> | null>;
}

/** Keys from the top level down to a value: strings for mapping keys, numbers for list indexes. */
export type KeyPath = (string | number)[];

export function getIn(root: unknown, path: KeyPath): unknown {
  let cur = root;
  for (const k of path) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string | number, unknown>)[k];
  }
  return cur;
}

/** The container holding the last key of `path`, or null when the path no longer exists. */
export function parentOf(fm: Record<string, unknown>, path: KeyPath): Record<string | number, unknown> | null {
  const parent = getIn(fm, path.slice(0, -1));
  return parent !== null && typeof parent === 'object' && path[path.length - 1] in (parent as object) ? (parent as Record<string | number, unknown>) : null;
}

/** Rebuilds a mapping with its keys renamed or reordered in place, so the writer sees a rename or a move. */
export function rebuild(obj: Record<string, unknown>, entries: [string, unknown][]): void {
  for (const k of Object.keys(obj)) delete obj[k];
  for (const [k, v] of entries) obj[k] = v;
}

/** Type store key: the plain name at the top level, the escaped dot path below it. */
export function typeKey(path: KeyPath): string {
  if (path.length === 1) return String(path[0]);
  return path.map((k) => String(k).replace(/[\\.]/g, (c) => '\\' + c)).join('.');
}

/** Mappings and non-empty lists of mappings show as collapsible groups. */
export function isGroupValue(v: unknown): boolean {
  if (v === null || typeof v !== 'object') return false;
  if (!Array.isArray(v)) return true;
  return v.length > 0 && v.every((x) => x !== null && typeof x === 'object' && !Array.isArray(x));
}

// Groups load on first use, so notes without nested properties never fetch the code.
// The block lives in an editor widget that can be redrawn while a chunk loads, hence lazyComponent.
const NestedGroup = lazyComponent(() => import('./NestedGroup'));
const DateField = lazyComponent(() => import('./DateField').then((m) => ({ default: m.DateField })));
const PropertySummary = lazyComponent(() => import('./PropertySummary'));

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
export function AcInput(p: AcInputProps): JSX.Element {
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
      if (!el.closest('.pp-document')) e.stopPropagation();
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
      <div class="pp-text-field">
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
      </div>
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
  return <Suspense><DateField app={p.ctx.app} value={p.value()} withTime={p.withTime} label={p.withTime ? 'Edit date and time' : 'Edit date'} readOnly={p.ctx.readOnly} onChange={p.set} /></Suspense>;
}

export function Row(p: { ctx: Ctx; path: KeyPath; value: Accessor<unknown>; depth?: number }): JSX.Element {
  const { ctx } = p;
  let nameEl: HTMLInputElement | undefined;
  let valueCell!: HTMLDivElement;

  const name = () => String(p.path[p.path.length - 1]);
  const key = () => typeKey(p.path);
  const nested = () => isNestedValue(p.value());
  const type = createMemo<PropertyType>(
    () =>
      ctx.sharedType(key()) ??
      ctx.overrides()[key()] ??
      inferType(name(), p.value(), (p.path.length === 1 ? ctx.app.metadata.propertyNames() : ctx.app.metadata.propertyPaths?.())?.get(key())?.type),
  );

  const setValue = (v: unknown) => {
    const path = p.path;
    ctx.mutate(fm => {
      const parent = parentOf(fm, path);
      if (parent) parent[path[path.length - 1]] = v;
    });
  };
  const remove = () => {
    const path = p.path;
    ctx.setOverride(key(), null);
    ctx.mutate(fm => {
      const parent = parentOf(fm, path);
      if (!parent) return;
      if (Array.isArray(parent)) parent.splice(path[path.length - 1] as number, 1);
      else delete parent[path[path.length - 1]];
    });
  };
  const siblings = (): string[] => {
    const parent = p.path.length === 1 ? ctx.data() : getIn(ctx.data(), p.path.slice(0, -1));
    return parent && typeof parent === 'object' && !Array.isArray(parent) ? Object.keys(parent) : [];
  };
  const rename = (raw: string, el: HTMLInputElement) => {
    const next = raw.trim();
    const old = name();
    if (!next || next === old) {
      el.value = old;
      return;
    }
    if (hasKey(siblings().filter(k => k !== old), next)) {
      ctx.app.ui.notice(`A property named "${next}" already exists`, { kind: 'error' });
      el.value = old;
      return;
    }
    const oldKey = key();
    const override = ctx.overrides()[oldKey];
    ctx.setOverride(oldKey, null);
    if (override) ctx.setOverride(typeKey([...p.path.slice(0, -1), next]), override);
    const path = p.path;
    ctx.mutate(fm => {
      const parent = parentOf(fm, path);
      if (!parent || Array.isArray(parent)) return;
      rebuild(parent as Record<string, unknown>, Object.entries(parent).map(([k, v]) => [k === old ? next : k, v]));
    });
  };
  const changeType = (next: PropertyType) => {
    const k = key();
    const path = p.path;
    ctx.setOverride(k, next);
    ctx.setSharedType(k, next);
    ctx.mutate(fm => {
      const parent = parentOf(fm, path);
      if (parent) parent[path[path.length - 1]] = coerceValue(parent[path[path.length - 1]], next);
    });
  };
  /** Moves the entry up or down among its siblings. */
  const move = (delta: number) => {
    const path = p.path;
    ctx.mutate(fm => {
      const parent = parentOf(fm, path);
      if (!parent || Array.isArray(parent)) return;
      const entries = Object.entries(parent);
      const i = entries.findIndex(([k]) => k === path[path.length - 1]);
      const j = i + delta;
      if (i < 0 || j < 0 || j >= entries.length) return;
      [entries[i], entries[j]] = [entries[j], entries[i]];
      rebuild(parent as Record<string, unknown>, entries);
    });
  };
  const toGroup = () => {
    const path = p.path;
    ctx.mutate(fm => {
      const parent = parentOf(fm, path);
      if (parent) parent[path[path.length - 1]] = {};
    });
  };
  const typeChoices = (): PropertyType[] => {
    const base: PropertyType[] = ['text', 'multitext', 'number', 'checkbox', 'date', 'datetime'];
    const lower = name().toLowerCase();
    if (p.path.length === 1 && lower === 'tags') base.push('tags');
    if (p.path.length === 1 && lower === 'aliases') base.push('aliases');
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
    const keys = siblings();
    const at = keys.indexOf(name());
    if (at > 0) items.push({ label: 'Move up', icon: 'arrow-up', onClick: () => move(-1) });
    if (at >= 0 && at < keys.length - 1) items.push({ label: 'Move down', icon: 'arrow-down', onClick: () => move(1) });
    if (!nested()) items.push({ label: 'Convert to group', icon: 'list-tree', onClick: toGroup });
    items.push({ label: 'Remove', icon: 'trash-2', danger: true, onClick: remove });
    ctx.app.ui.menu(items, e);
  };

  onMount(() => {
    if (ctx.focusAfterMount.key !== key()) return;
    ctx.focusAfterMount.key = null;
    queueMicrotask(() => valueCell.querySelector<HTMLElement>('input, [tabindex]')?.focus());
  });

  const vp = (): ValueProps => ({ ctx, name: key(), value: p.value, set: setValue });

  return (
    <Show
      when={!isGroupValue(p.value())}
      fallback={
        <Suspense>
          <NestedGroup ctx={ctx} path={p.path} value={p.value} depth={p.depth ?? 0} actions={{ rename, remove, move, siblings }} />
        </Suspense>
      }
    >
    <div class="pp-row" classList={{ 'pp-row-invalid': nested() }} style={p.depth ? { '--pp-depth': p.depth } : undefined}>
      <Show
        when={!ctx.readOnly}
        fallback={
          <span class="pp-type">
            <Icon name={typeIcon(type())} size={14} />
          </span>
        }
      >
        <button type="button" class="pp-type" aria-label={`Property type for ${key()}`} onClick={openMenu}>
          <Icon name={typeIcon(type())} size={14} />
        </button>
      </Show>
      <Show when={!ctx.readOnly} fallback={<span class="pp-name pp-name-static">{name()}</span>}>
        <AcInput
          class="pp-name"
          value={name()}
          items={ctx.nameSuggestions}
          ref={el => (nameEl = el)}
          onEnter={(v, el) => {
            rename(v, el);
            el.blur();
          }}
          onBlur={(v, el) => rename(v, el)}
          onKey={(e, el) => {
            if (e.key === 'Escape') {
              el.value = name();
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
    </Show>
  );
}

export function DraftRow(p: { ctx: Ctx; parent?: KeyPath; depth?: number; onDone: () => void }): JSX.Element {
  const { ctx } = p;
  const parent = p.parent ?? [];
  let done = false;
  const finish = (raw: string) => {
    if (done) return;
    const name = raw.trim();
    if (!name) {
      done = true;
      p.onDone();
      return;
    }
    const container = parent.length ? getIn(ctx.data(), parent) : ctx.data();
    const taken = container && typeof container === 'object' && !Array.isArray(container) ? Object.keys(container) : ctx.keys();
    if (hasKey(taken, name)) {
      ctx.app.ui.notice(`A property named "${name}" already exists`, { kind: 'error' });
      done = true;
      p.onDone();
      return;
    }
    done = true;
    const key = typeKey([...parent, name]);
    const known = (parent.length ? ctx.app.metadata.propertyPaths?.() : ctx.app.metadata.propertyNames())?.get(key)?.type;
    const type = inferType(name, null, known);
    ctx.setOverride(key, type);
    ctx.focusAfterMount.key = key;
    ctx.mutate(fm => {
      const target = parent.length ? getIn(fm, parent) : fm;
      if (target && typeof target === 'object' && !Array.isArray(target) && !(name in target)) (target as Record<string, unknown>)[name] = emptyValue(type);
    });
    p.onDone();
  };
  return (
    <div class="pp-row" style={p.depth ? { '--pp-depth': p.depth } : undefined}>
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
  const disclosureId = createUniqueId();
  const [margin, setMargin] = createSignal(false);
  const [collapsed, setCollapsed] = createSignal(!!props.document && propertiesCollapsed(props.app, props.sourcePath()));
  const [mounted, setMounted] = createSignal(!collapsed());
  let stopAnchor = () => {};
  const anchorScroll = () => {
    stopAnchor();
    if (!root || !props.document) return;
    const scroller = root.closest<HTMLElement>('.cm-scroller, .md-reading-scroll');
    if (!scroller || root.getBoundingClientRect().bottom >= scroller.getBoundingClientRect().top) return;
    const height = root.getBoundingClientRect().height;
    const scroll = scroller.scrollTop;
    const previous = scroller.style.overflowAnchor;
    scroller.style.overflowAnchor = 'none';
    const observer = new ResizeObserver(() => { scroller.scrollTop = scroll + root.getBoundingClientRect().height - height; });
    observer.observe(root);
    const token = getComputedStyle(root).getPropertyValue('--duration-fast').trim();
    const duration = parseFloat(token) * (token.endsWith('ms') ? 1 : 1000);
    const timer = setTimeout(() => stopAnchor(), duration * 2);
    stopAnchor = () => { clearTimeout(timer); observer.disconnect(); scroller.style.overflowAnchor = previous; stopAnchor = () => {}; };
  };
  const changeCollapsed = (next: boolean) => {
    if (margin()) return;
    if (props.document) rememberProperties(props.app, props.sourcePath(), next);
    else setCollapsed(next);
  };
  createEffect(() => {
    const next = !margin() && !!props.document && propertiesCollapsed(props.app, props.sourcePath());
    if (props.document && next !== untrack(collapsed)) { anchorScroll(); setCollapsed(next); }
    if (!next) setMounted(true);
  });
  onMount(() => {
    if (!props.document) return;
    let disposed = false;
    const updateMargin = () => setMargin(!!root.closest('.md-view')?.hasAttribute('data-margin-wide') && !!root.closest('[data-layout-margin="notes"]'));
    const observer = new MutationObserver(updateMargin);
    // CodeMirror attaches a header widget after its Solid root mounts.
    queueMicrotask(() => {
      if (disposed) return;
      for (let el: Element | null = root.parentElement; el; el = el.parentElement) observer.observe(el, { attributes: true, attributeFilter: ['data-margin-wide', 'data-layout-margin'] });
      updateMargin();
    });
    onCleanup(() => { disposed = true; observer.disconnect(); });
  });
  onCleanup(() => stopAnchor());
  const [draft, setDraft] = createSignal(false);
  const [overrides, setOverrides] = createSignal<Record<string, PropertyType>>({});
  const shared = propertyTypes(props.app);
  onMount(() => onCleanup(watchOverflow(root)));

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
    data: () => parsed().data,
  };

  const handle: PropertiesHandle = {
    addProperty() {
      if (props.readOnly || parsed().error) return;
      changeCollapsed(false);
      setDraft(true);
    },
    focusFirst() {
      changeCollapsed(false);
      queueMicrotask(() => root.querySelector<HTMLElement>('.pp-row input, .pp-row button, .pp-add')?.focus());
    },
    toggle() { changeCollapsed(!collapsed()); },
  };
  props.ref?.(handle);

  return (
    <div class="pp" classList={{ 'pp-readonly': !!props.readOnly, 'pp-document': !!props.document, 'pp-collapsed': collapsed(), 'pp-margin': margin() }} ref={root}
      onKeyDown={(e) => { if (e.key === 'Escape' && props.onEscape) { e.preventDefault(); e.stopPropagation(); props.onEscape(); } }}>
      <Show when={!props.embedded}>
        <div class="pp-summary-line">
        <button
          type="button"
          class="pp-header"
          aria-expanded={!collapsed()}
          aria-label="Toggle properties"
          aria-controls={`${disclosureId}-body`}
          aria-describedby={`${disclosureId}-count`}
          disabled={margin()}
          onClick={() => handle.toggle()}
        >
          <Icon name={collapsed() ? 'chevron-right' : 'chevron-down'} size={14} />
          <span class="pp-header-label" id={`${disclosureId}-count`}>
            <span classList={{ 'is-hidden': collapsed() }}>Properties</span>
            <span classList={{ 'is-hidden': !collapsed() }}>{keys().length} {keys().length === 1 ? 'property' : 'properties'}</span>
          </span>
        </button>
        <Show when={collapsed()}><Suspense><PropertySummary app={props.app} data={parsed().data} /></Suspense></Show>
        </div>
      </Show>
      <div class="pp-body" id={`${disclosureId}-body`} inert={collapsed()}
        onTransitionRun={() => root.classList.add('pp-transitioning')}
        onTransitionEnd={() => root.classList.remove('pp-transitioning')}
        onTransitionCancel={() => root.classList.remove('pp-transitioning')}><div class="pp-body-inner">
      <Show when={mounted()}>
        <Show
          when={!parsed().error}
          fallback={
            <div class="pp-error" title={parsed().error ?? undefined}>
              {INVALID_TEXT}
            </div>
          }
        >
          <div class="pp-rows">
            <For each={keys()}>{name => <Row ctx={ctx} path={[name]} value={() => parsed().data?.[name]} />}</For>
            <Show when={draft()}>
              <DraftRow ctx={ctx} onDone={() => setDraft(false)} />
            </Show>
          </div>
          <Show when={!props.readOnly && !draft() && !props.embedded}>
            <button type="button" class="pp-add" onClick={() => handle.addProperty()}>
              <Icon name="plus" size={14} />
              <span>Add property</span>
            </button>
          </Show>
        </Show>
      </Show>
      </div></div>
    </div>
  );
}

/** Renders into a plain element (used inside a CodeMirror widget). Returns dispose. */
export function mountProperties(el: HTMLElement, props: PropertiesProps): () => void {
  return render(() => <Properties {...props} />, el);
}
