import { createMemo, createSignal, For, Show, type JSX } from 'solid-js';
import type { App } from '@/core/app';
import { parsePath } from '@/core/metadata/propertyPath';
import { propertyTypes } from '@/core/metadata/propertyTypes';
import { Icon } from '@/ui/primitives';
import type { BaseController } from './controller';
import { columnLabel, compileExpression, parsePropertyId } from './engine';
import type { ColumnInfo } from './layout';
import { PopItem, Popover, type Anchor } from './ui/Popover';
import {
  columnType, editTessera, NUMBER_FORMATS, SETTABLE_TYPES, tesseraOptions, TYPE_ICONS, TYPE_LABELS, type ColumnType,
} from './viewOptions';

type Sub = { kind: 'type' | 'format' | 'insert-left' | 'insert-right' | 'formula'; el: HTMLElement } | null;

/** Notion-style menu for one column: rename, type, sort, filter, group, wrap, hide and insert. */
export function HeaderMenu(props: {
  app: App;
  ctl: BaseController;
  /** The column, or null for the "add a property" button at the end of the header. */
  info: ColumnInfo | null;
  anchor: HTMLElement;
  infos: ColumnInfo[];
  addFilter: (id: string) => void;
  onClose: () => void;
}) {
  const [sub, setSub] = createSignal<Sub>(null);
  const info = props.info;
  if (!info) {
    return <PropertyPicker app={props.app} ctl={props.ctl} anchor={props.anchor} title="Add a property" exclude={props.infos.map((i) => i.col.id)} onPick={(id) => insertAt(props.ctl, props.infos, id, props.infos.length)} onClose={props.onClose} />;
  }
  const id = info.col.id;
  const isNote = info.col.kind === 'note';
  const order = () => props.infos.map((i) => i.col.id);
  const close = () => props.onClose();
  const view = () => props.ctl.view();
  const wrapped = () => (tesseraOptions(view()).wrap ?? []).includes(id);

  const rename = (label: string) => {
    const clean = label.trim();
    props.ctl.edit((d) => {
      const fallback = columnLabel({ ...d, properties: {} }, id);
      const cfg = { ...(d.properties[id] ?? {}) };
      if (!clean || clean === fallback) delete cfg.displayName;
      else cfg.displayName = clean;
      if (Object.keys(cfg).length) d.properties[id] = cfg;
      else delete d.properties[id];
    });
  };
  const sort = (direction: 'ASC' | 'DESC') => {
    props.ctl.editView((v) => (v.sort = [{ property: id, direction }, ...(v.sort ?? []).filter((s) => s.property !== id)]));
    close();
  };

  return (
    <Popover anchor={props.anchor} onClose={close} label={`${info.col.label} options`} class="db-menu db-header-menu">
      <div class="db-rename">
          <Icon name={TYPE_ICONS[info.type]} size={14} class="db-rename-icon" />
          <input
            class="db-input"
            value={info.col.label}
            aria-label="Property name"
            data-autofocus
            spellcheck={false}
            disabled={!props.ctl.writable()}
            onChange={(e) => rename(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                rename(e.currentTarget.value);
                close();
              }
            }}
          />
      </div>
      <Show when={isNote}>
        <PopItem
          icon={<Icon name={TYPE_ICONS[info.type]} size={15} />}
          label="Type"
          hint={TYPE_LABELS[info.type]}
          trailing={<Icon name="chevron-right" size={13} class="db-pop-more" />}
          onSelect={(e) => setSub({ kind: 'type', el: e.currentTarget as HTMLElement })}
        />
      </Show>
      <Show when={info.type === 'number'}>
        <PopItem
          icon={<Icon name="hash" size={15} />}
          label="Number format"
          hint={NUMBER_FORMATS.find((f) => f.id === (info.numberFormat ?? 'plain'))?.label}
          trailing={<Icon name="chevron-right" size={13} class="db-pop-more" />}
          onSelect={(e) => setSub({ kind: 'format', el: e.currentTarget as HTMLElement })}
        />
      </Show>
      <Show when={info.col.kind === 'formula'}>
        <PopItem icon={<Icon name="sigma" size={15} />} label="Edit formula" trailing={<Icon name="chevron-right" size={13} class="db-pop-more" />} onSelect={(e) => setSub({ kind: 'formula', el: e.currentTarget as HTMLElement })} />
      </Show>
      <div class="db-pop-sep" />
      <PopItem icon={<Icon name="arrow-up" size={15} />} label="Sort ascending" onSelect={() => sort('ASC')} />
      <PopItem icon={<Icon name="arrow-down" size={15} />} label="Sort descending" onSelect={() => sort('DESC')} />
      <PopItem
        icon={<Icon name="filter" size={15} />}
        label="Filter"
        onSelect={() => {
          close();
          props.addFilter(id);
        }}
      />
      <PopItem
        icon={<Icon name="layers" size={15} />}
        label={view()?.groupBy?.property === id ? 'Ungroup' : 'Group by'}
        onSelect={() => {
          props.ctl.editView((v) => {
            if (v.groupBy?.property === id) delete v.groupBy;
            else v.groupBy = { property: id, direction: 'ASC' };
          });
          close();
        }}
      />
      <div class="db-pop-sep" />
      <PopItem
        icon={<Icon name="align-left" size={15} />}
        label="Wrap text"
        trailing={<span class="db-switch" classList={{ 'is-on': wrapped() }} aria-hidden="true" />}
        onSelect={() =>
          props.ctl.editView((v) =>
            editTessera(v, (t) => {
              const s = new Set(t.wrap ?? []);
              if (s.has(id)) s.delete(id);
              else s.add(id);
              t.wrap = [...s];
            }),
          )
        }
      />
      <PopItem icon={<Icon name="arrow-left-to-line" size={15} />} label="Insert left" trailing={<Icon name="chevron-right" size={13} class="db-pop-more" />} onSelect={(e) => setSub({ kind: 'insert-left', el: e.currentTarget as HTMLElement })} />
      <PopItem icon={<Icon name="arrow-right-to-line" size={15} />} label="Insert right" trailing={<Icon name="chevron-right" size={13} class="db-pop-more" />} onSelect={(e) => setSub({ kind: 'insert-right', el: e.currentTarget as HTMLElement })} />
      <Show when={info.index > 0 || order().length > 1}>
        <PopItem
          icon={<Icon name="eye-off" size={15} />}
          label="Hide in view"
          onSelect={() => {
            props.ctl.editView((v) => (v.order = order().filter((x) => x !== id)));
            close();
          }}
        />
      </Show>

      <Show when={sub()}>
        {(s) => (
          <>
            <Show when={s().kind === 'type'}>
              <TypeMenu app={props.app} ctl={props.ctl} info={info} anchor={s().el} onClose={() => setSub(null)} onDone={close} />
            </Show>
            <Show when={s().kind === 'format'}>
              <Popover anchor={s().el} placement="right-start" onClose={() => setSub(null)} label="Number format" class="db-menu">
                <For each={NUMBER_FORMATS}>
                  {(f) => (
                    <PopItem
                      label={f.label}
                      checked={(info.numberFormat ?? 'plain') === f.id}
                      trailing={(info.numberFormat ?? 'plain') === f.id ? <Icon name="check" size={14} class="db-pop-check" /> : undefined}
                      onSelect={() => {
                        props.ctl.editView((v) => editTessera(v, (t) => {
                          const m = { ...(t.numberFormat ?? {}) };
                          if (f.id === 'plain') delete m[id];
                          else m[id] = f.id;
                          t.numberFormat = m;
                        }));
                        close();
                      }}
                    />
                  )}
                </For>
              </Popover>
            </Show>
            <Show when={s().kind === 'formula'}>
              <FormulaEditor ctl={props.ctl} name={parsePropertyId(id).name} anchor={s().el} onClose={() => setSub(null)} />
            </Show>
            <Show when={s().kind === 'insert-left' || s().kind === 'insert-right'}>
              <PropertyPicker
                app={props.app}
                ctl={props.ctl}
                anchor={s().el}
                placement="right-start"
                title={s().kind === 'insert-left' ? 'Insert left' : 'Insert right'}
                exclude={order()}
                onPick={(pid) => insertAt(props.ctl, props.infos, pid, info.index + (s().kind === 'insert-right' ? 1 : 0))}
                onClose={() => setSub(null)}
                onDone={close}
              />
            </Show>
          </>
        )}
      </Show>
    </Popover>
  );
}

function insertAt(ctl: BaseController, infos: ColumnInfo[], id: string, at: number): void {
  const ids = infos.map((i) => i.col.id).filter((x) => x !== id);
  ids.splice(Math.max(0, Math.min(at, ids.length)), 0, id);
  ctl.editView((v) => (v.order = ids));
}

function TypeMenu(props: { app: App; ctl: BaseController; info: ColumnInfo; anchor: HTMLElement; onClose: () => void; onDone: () => void }) {
  const set = async (type: ColumnType, store: string) => {
    const id = props.info.col.id;
    props.ctl.editView((v) =>
      editTessera(v, (t) => {
        const m = { ...(t.columnTypes ?? {}) };
        if (type === 'select' || type === 'url' || type === 'text') m[id] = type;
        else delete m[id];
        t.columnTypes = m;
      }),
    );
    // The shared store is what the properties editor reads, so a type change applies vault-wide.
    await propertyTypes(props.app).set(props.info.col.name, store);
    props.onDone();
  };
  return (
    <Popover anchor={props.anchor} placement="right-start" onClose={props.onClose} label="Property type" class="db-menu">
      <div class="db-pop-caption">Property type</div>
      <For each={SETTABLE_TYPES}>
        {(t) => (
          <PopItem
            icon={<Icon name={TYPE_ICONS[t.type]} size={15} />}
            label={TYPE_LABELS[t.type]}
            checked={props.info.type === t.type}
            trailing={props.info.type === t.type ? <Icon name="check" size={14} class="db-pop-check" /> : undefined}
            onSelect={() => void set(t.type, t.store)}
          />
        )}
      </For>
      <div class="db-pop-note">Types other than select and URL apply to this property in every note.</div>
    </Popover>
  );
}

function FormulaEditor(props: { ctl: BaseController; name: string; anchor: HTMLElement; onClose: () => void }) {
  const [text, setText] = createSignal(props.ctl.def().formulas[props.name] ?? '');
  const error = createMemo(() => (text().trim() ? compileExpression(text()).error : undefined));
  const save = () => {
    if (error()) return;
    props.ctl.edit((d) => (d.formulas[props.name] = text()));
    props.onClose();
  };
  return (
    <Popover anchor={props.anchor} placement="right-start" onClose={props.onClose} label="Edit formula" class="db-formula-pop">
      <div class="db-pop-caption">formula.{props.name}</div>
      <textarea
        class="db-input db-code"
        rows={3}
        value={text()}
        spellcheck={false}
        aria-label="Formula"
        onInput={(e) => setText(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) save();
        }}
      />
      <Show when={error()}>
        <div class="db-inline-error" role="alert">
          <Icon name="triangle-alert" size={13} /> {error()}
        </div>
      </Show>
      <div class="db-pop-actions">
        <button type="button" class="db-btn is-primary" disabled={!!error()} onClick={save}>
          Save
        </button>
      </div>
    </Popover>
  );
}

/** Searchable list of properties not shown in the view, with a way to start a new one. */
export function PropertyPicker(props: {
  app: App;
  ctl: BaseController;
  anchor: Anchor;
  title: string;
  exclude: string[];
  placement?: 'bottom-start' | 'bottom-end' | 'right-start';
  /** Allow typing a name that no note uses yet. Default true. */
  allowNew?: boolean;
  onPick: (id: string) => void;
  onClose: () => void;
  onDone?: () => void;
  footer?: JSX.Element;
}) {
  const [q, setQ] = createSignal('');
  const options = createMemo(() => {
    const ex = new Set(props.exclude);
    const query = q().trim().toLowerCase();
    return props.ctl
      .availableProperties()
      .filter((p) => !ex.has(p.id) && !(p.kind === 'note' && ex.has(p.label)))
      .filter((p) => !query || p.label.toLowerCase().includes(query))
      .slice(0, 300);
  });
  const typeOf = (id: string): ColumnType => {
    const { kind, name } = parsePropertyId(id);
    return columnType(props.app, props.ctl.view(), { id, kind, name, label: name });
  };
  const canCreate = () => props.allowNew !== false && /^[^.\s][^\n]*$/.test(q().trim()) && !props.ctl.availableProperties().some((p) => p.label === q().trim());
  const pick = (id: string) => {
    props.onPick(id);
    (props.onDone ?? props.onClose)();
  };
  return (
    <Popover anchor={props.anchor} placement={props.placement} onClose={props.onClose} label={props.title} class="db-menu db-prop-picker">
      <input
        class="db-input db-search-input"
        type="search"
        data-nav-input
        data-autofocus
        placeholder="Search for a property"
        aria-label="Search properties"
        value={q()}
        onInput={(e) => setQ(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            const first = options()[0];
            if (first) pick(first.id);
            else if (canCreate()) pick(`note.${q().trim()}`);
          }
        }}
      />
      <div class="db-pop-scroll">
        <For each={options()}>
          {(p) => {
            // Nested paths sit under their parent, showing their own key; a search shows the whole path.
            const label = () =>
              p.depth && !q().trim() ? (
                <span class="db-prop-nested" style={{ 'padding-left': `${p.depth * 14}px` }} title={p.label}>
                  {parsePath(p.label).pop()}
                </span>
              ) : (
                p.label
              );
            return <PopItem role="option" icon={<Icon name={TYPE_ICONS[typeOf(p.id)]} size={15} />} label={label()} onSelect={() => pick(p.id)} />;
          }}
        </For>
        <Show when={canCreate()}>
          <PopItem role="option" icon={<Icon name="plus" size={15} />} label={<>New property <b>{q().trim()}</b></>} onSelect={() => pick(`note.${q().trim()}`)} />
        </Show>
        <Show when={!options().length && !canCreate()}>
          <div class="db-pop-empty">No matching properties</div>
        </Show>
      </div>
      <Show when={props.footer}>
        <div class="db-pop-sep" />
        {props.footer}
      </Show>
    </Popover>
  );
}
