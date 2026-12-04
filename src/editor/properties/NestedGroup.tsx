import { createMemo, createSignal, For, Show, type Accessor, type JSX } from 'solid-js';
import type { App } from '@/core/app';
import type { MenuItem } from '@/ui/api';
import { Icon } from '@/ui/Icon';
import { AcInput, DraftRow, getIn, parentOf, Row, typeKey, type Ctx, type KeyPath } from './Properties';
import './nested.css';

/**
 * A nested mapping or a list of mappings in the Properties widget: a collapsible header with the
 * key, a count and a menu, then one indented row per key (or one numbered sub-group per item).
 * Leaves use the ordinary rows and editors. Very large groups render in pages of PAGE rows.
 */

const PAGE = 200;

// Collapsed groups per note, saved with the app settings so they survive a reload. Only the
// most recently changed MAX_NOTES notes are kept.
const MAX_NOTES = 300;
const DATA_KEY = 'properties-collapsed';
const collapsedByApp = new WeakMap<App, Map<string, Set<string>>>();

function collapsedNotes(app: App): Map<string, Set<string>> {
  let byNote = collapsedByApp.get(app);
  if (!byNote) {
    const saved = app.settings.data<Record<string, string[]>>(DATA_KEY, {});
    byNote = new Map(Object.entries(saved).map(([note, paths]) => [note, new Set(paths)]));
    collapsedByApp.set(app, byNote);
  }
  return byNote;
}

function isCollapsed(app: App, note: string, path: string): boolean {
  return collapsedNotes(app).get(note)?.has(path) ?? false;
}

function setCollapsed(app: App, note: string, path: string, collapsed: boolean): void {
  const byNote = collapsedNotes(app);
  const set = byNote.get(note) ?? new Set<string>();
  byNote.delete(note);
  if (collapsed) set.add(path);
  else set.delete(path);
  if (set.size) byNote.set(note, set);
  while (byNote.size > MAX_NOTES) byNote.delete(byNote.keys().next().value!);
  app.settings.setData(DATA_KEY, Object.fromEntries([...byNote].map(([n, paths]) => [n, [...paths]])));
}

interface Actions {
  rename: (raw: string, el: HTMLInputElement) => void;
  remove: () => void;
  move: (delta: number) => void;
  siblings: () => string[];
}

export default function NestedGroup(p: { ctx: Ctx; path: KeyPath; value: Accessor<unknown>; depth: number; actions: Actions }): JSX.Element {
  const { ctx } = p;
  const id = () => typeKey(p.path);
  const [open, setOpen] = createSignal(!isCollapsed(ctx.app, ctx.sourcePath(), id()));
  const [limit, setLimit] = createSignal(PAGE);
  const [draft, setDraft] = createSignal(false);
  const last = () => p.path[p.path.length - 1];
  const isItem = () => typeof last() === 'number';
  const isList = () => Array.isArray(p.value());
  const children = createMemo<KeyPath[number][]>(() => {
    const v = p.value();
    if (Array.isArray(v)) return v.map((_, i) => i);
    return v && typeof v === 'object' ? Object.keys(v) : [];
  });
  const count = () => {
    const n = children().length;
    return isList() ? `${n} ${n === 1 ? 'item' : 'items'}` : `${n} ${n === 1 ? 'property' : 'properties'}`;
  };

  const toggle = () => {
    const next = !open();
    setOpen(next);
    setCollapsed(ctx.app, ctx.sourcePath(), id(), !next);
  };

  const mutateHere = (fn: (container: unknown, parent: Record<string | number, unknown>, key: string | number) => void) => {
    const path = p.path;
    ctx.mutate((fm) => {
      const parent = parentOf(fm, path);
      if (parent) fn(parent[path[path.length - 1]], parent, path[path.length - 1]);
    });
  };

  const addItem = () => {
    mutateHere((list) => {
      if (!Array.isArray(list)) return;
      const first = list[0];
      const key = first && typeof first === 'object' ? Object.keys(first)[0] : undefined;
      list.push(key ? { [key]: '' } : {});
    });
    setOpen(true);
  };
  const addProperty = () => {
    setOpen(true);
    setDraft(true);
  };
  const moveItem = (delta: number) => {
    const path = p.path;
    ctx.mutate((fm) => {
      const list = getIn(fm, path.slice(0, -1));
      const i = path[path.length - 1] as number;
      const j = i + delta;
      if (!Array.isArray(list) || j < 0 || j >= list.length) return;
      [list[i], list[j]] = [list[j], list[i]];
    });
  };
  const toText = async () => {
    const ok = await ctx.app.ui.confirm({
      title: 'Convert to text?',
      message: `The ${count()} inside "${String(last())}" are removed.`,
      confirmLabel: 'Convert',
      danger: true,
    });
    if (ok) mutateHere((_v, parent, key) => (parent[key] = ''));
  };

  const openMenu = (e: MouseEvent) => {
    const items: MenuItem[] = [];
    if (isList()) items.push({ label: 'Add item', icon: 'plus', onClick: addItem });
    else items.push({ label: 'Add property', icon: 'plus', onClick: addProperty });
    if (isItem()) {
      const list = getIn(ctx.data(), p.path.slice(0, -1));
      const i = last() as number;
      if (i > 0) items.push({ label: 'Move up', icon: 'arrow-up', onClick: () => moveItem(-1) });
      if (Array.isArray(list) && i < list.length - 1) items.push({ label: 'Move down', icon: 'arrow-down', onClick: () => moveItem(1) });
      items.push({ label: 'Remove item', icon: 'trash-2', danger: true, onClick: p.actions.remove });
    } else {
      const keys = p.actions.siblings();
      const at = keys.indexOf(String(last()));
      items.push({ label: 'Rename', icon: 'pencil', onClick: () => queueMicrotask(() => nameEl?.focus()) });
      if (at > 0) items.push({ label: 'Move up', icon: 'arrow-up', onClick: () => p.actions.move(-1) });
      if (at >= 0 && at < keys.length - 1) items.push({ label: 'Move down', icon: 'arrow-down', onClick: () => p.actions.move(1) });
      items.push({ label: 'Convert to text', icon: 'text', onClick: () => void toText() });
      items.push({ label: 'Remove', icon: 'trash-2', danger: true, onClick: p.actions.remove });
    }
    ctx.app.ui.menu(items, e);
  };

  let nameEl: HTMLInputElement | undefined;
  const label = () => (isItem() ? `${(last() as number) + 1}` : String(last()));

  return (
    <div class="pp-group" classList={{ 'is-open': open() }} data-path={id()} style={p.depth ? { '--pp-depth': p.depth } : undefined}>
      <div class="pp-row pp-group-head">
        <button type="button" class="pp-type pp-group-toggle" aria-expanded={open()} aria-label={open() ? `Collapse ${label()}` : `Expand ${label()}`} onClick={toggle}>
          <Icon name="chevron-right" size={14} class={open() ? 'pp-chevron is-open' : 'pp-chevron'} />
        </button>
        <Show when={!ctx.readOnly && !isItem()} fallback={<span class="pp-name pp-name-static" classList={{ 'pp-item-index': isItem() }}>{label()}</span>}>
          <AcInput
            class="pp-name"
            value={label()}
            ref={(el) => (nameEl = el)}
            onEnter={(v, el) => {
              p.actions.rename(v, el);
              el.blur();
            }}
            onBlur={(v, el) => p.actions.rename(v, el)}
            onKey={(e, el) => {
              if (e.key === 'Escape') {
                el.value = label();
                el.blur();
              }
            }}
          />
        </Show>
        <div class="pp-value-cell pp-group-meta">
          <button type="button" class="pp-group-count" onClick={toggle}>
            {count()}
          </button>
          <Show when={!ctx.readOnly}>
            <button
              type="button"
              class="pp-type pp-group-menu"
              aria-label={isList() ? `Add item to ${label()}` : `Add property to ${label()}`}
              title={isList() ? 'Add item' : 'Add property'}
              onClick={() => (isList() ? addItem() : addProperty())}
            >
              <Icon name="plus" size={14} />
            </button>
            <button type="button" class="pp-type pp-group-menu" aria-label={`Options for ${label()}`} onClick={openMenu}>
              <Icon name="ellipsis" size={14} />
            </button>
          </Show>
        </div>
      </div>
      <Show when={open()}>
        <div class="pp-group-body">
          <For each={children().slice(0, limit())}>
            {(k) => <Row ctx={ctx} path={[...p.path, k]} value={() => getIn(p.value(), [k])} depth={p.depth + 1} />}
          </For>
          <Show when={children().length > limit()}>
            <button type="button" class="pp-add pp-group-more" style={{ '--pp-depth': p.depth + 1 }} onClick={() => setLimit((n) => n + PAGE)}>
              Show {Math.min(PAGE, children().length - limit())} more of {children().length - limit()}
            </button>
          </Show>
          <Show when={draft()}>
            <DraftRow ctx={ctx} parent={p.path} depth={p.depth + 1} onDone={() => setDraft(false)} />
          </Show>
          <Show when={!ctx.readOnly && !draft() && children().length === 0}>
            <button type="button" class="pp-add pp-group-add" style={{ '--pp-depth': p.depth + 1 }} onClick={() => (isList() ? addItem() : addProperty())}>
              <Icon name="plus" size={14} />
              <span>{isList() ? 'Add item' : 'Add property'}</span>
            </button>
          </Show>
        </div>
      </Show>
    </div>
  );
}
