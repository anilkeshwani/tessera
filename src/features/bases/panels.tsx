import { createMemo, createSignal, For, Show, type JSX } from 'solid-js';
import type { App } from '@/core/app';
import { Icon } from '@/ui/primitives';
import type { BaseController } from './controller';
import { compileExpression, parsePropertyId } from './engine';
import {
  buildCondition, fromNode, mapAt, parseCondition, toNode,
  type Cond, type CondOp, type FNode, type LiteralKind,
} from './engine/filterModel';
import { parseForType } from './editors';
import { PropertyPicker } from './HeaderMenu';
import type { ColumnInfo } from './layout';
import { PopItem, Popover } from './ui/Popover';
import { CARD_SIZES, columnType, editTessera, tesseraOptions, TYPE_ICONS, type ColumnType } from './viewOptions';
import { TemplatePicker } from '../workflow/templates/templatePickers';
import { setProp } from './values';

type Opt = { id: string; label: string };

export function PropertySelect(props: { ctl: BaseController; value: string; onChange: (id: string) => void; allowNone?: boolean; label: string; disabled?: boolean }) {
  const options = createMemo<Opt[]>(() => {
    const base = props.ctl.availableProperties().map((p) => ({ id: p.id, label: p.label }));
    if (props.value && !base.some((o) => o.id === props.value)) base.push({ id: props.value, label: props.value.replace(/^note\./, '') });
    return base;
  });
  return (
    <select class="db-select" aria-label={props.label} disabled={props.disabled} value={props.value} onChange={(e) => props.onChange(e.currentTarget.value)}>
      <Show when={props.allowNone}>
        <option value="" selected={props.value === ''}>None</option>
      </Show>
      <For each={options()}>{(o) => <option value={o.id} selected={o.id === props.value}>{o.label}</option>}</For>
    </select>
  );
}

// ---- filters ----

type Category = 'text' | 'number' | 'date' | 'bool' | 'list';

export function categoryOf(app: App, ctl: BaseController, prop: string): Category {
  if (prop === 'file.size') return 'number';
  if (prop === 'file.ctime' || prop === 'file.mtime') return 'date';
  if (prop === 'file.tags' || prop === 'file.links' || prop === 'file.embeds' || prop === 'file.backlinks') return 'list';
  if (prop.startsWith('file.') || prop.startsWith('formula.')) return 'text';
  const { kind, name } = parsePropertyId(prop);
  const t = columnType(app, ctl.view(), { id: prop, kind, name, label: name });
  if (t === 'number') return 'number';
  if (t === 'date' || t === 'datetime') return 'date';
  if (t === 'checkbox') return 'bool';
  if (t === 'multiselect' || t === 'tags') return 'list';
  return 'text';
}

const KIND: Record<Category, LiteralKind> = { text: 'text', number: 'number', date: 'date', bool: 'bool', list: 'text' };

export function opsFor(cat: Category): { op: CondOp; label: string }[] {
  const empty = [{ op: 'isEmpty' as CondOp, label: 'is empty' }, { op: '!isEmpty' as CondOp, label: 'is not empty' }];
  switch (cat) {
    case 'number':
      return [{ op: '==', label: '=' }, { op: '!=', label: '≠' }, { op: '>', label: '>' }, { op: '<', label: '<' }, { op: '>=', label: '≥' }, { op: '<=', label: '≤' }, ...empty];
    case 'date':
      return [{ op: '==', label: 'is' }, { op: '!=', label: 'is not' }, { op: '<', label: 'is before' }, { op: '>', label: 'is after' }, { op: '<=', label: 'is on or before' }, { op: '>=', label: 'is on or after' }, ...empty];
    case 'bool':
      return [{ op: '==', label: 'is' }];
    case 'list':
      return [{ op: 'contains', label: 'contains' }, { op: '!contains', label: 'does not contain' }, ...empty];
    default:
      return [
        { op: '==', label: 'is' }, { op: '!=', label: 'is not' }, { op: 'contains', label: 'contains' }, { op: '!contains', label: 'does not contain' },
        { op: 'startsWith', label: 'starts with' }, { op: 'endsWith', label: 'ends with' }, ...empty,
      ];
  }
}

const FILE_OPS: { op: CondOp; label: string }[] = [
  { op: 'hasTag', label: 'has tag' }, { op: '!hasTag', label: 'does not have tag' },
  { op: 'inFolder', label: 'is in folder' }, { op: '!inFolder', label: 'is not in folder' },
];

export const isFileOp = (op: CondOp) => op === 'hasTag' || op === '!hasTag' || op === 'inFolder' || op === '!inFolder';

/** Short human text for a filter statement, used on pills. */
export function describeCondition(ctl: BaseController, app: App, expr: string): { prop: string; text: string } {
  const c = parseCondition(expr);
  if (!c) return { prop: 'Advanced', text: expr.length > 48 ? `${expr.slice(0, 46)}…` : expr };
  if (isFileOp(c.op)) {
    const not = c.op.startsWith('!');
    return { prop: c.op.includes('Tag') ? 'Tag' : 'Folder', text: `${not ? 'is not' : 'is'} ${c.value || '…'}` };
  }
  const label = ctl.availableProperties().find((p) => p.id === c.prop)?.label ?? c.prop.replace(/^note\./, '');
  const op = opsFor(categoryOf(app, ctl, c.prop)).find((o) => o.op === c.op)?.label ?? c.op;
  const needsValue = c.op !== 'isEmpty' && c.op !== '!isEmpty';
  return { prop: label === 'file.name' ? 'Name' : label, text: needsValue ? `${op} ${c.value === '' ? '…' : c.value}` : op };
}

/** One filter statement as property, operator and value controls, with a switch to raw expression mode. */
export function ConditionEditor(props: { app: App; ctl: BaseController; expr: string; onChange: (expr: string) => void; onRemove: () => void; compact?: boolean }) {
  const parsed = createMemo(() => parseCondition(props.expr));
  const [raw, setRaw] = createSignal(false);
  const err = createMemo(() => (props.expr.trim() ? compileExpression(props.expr).error : undefined));
  const cond = () => parsed()!;
  const cat = () => categoryOf(props.app, props.ctl, cond().prop);
  const fileOp = () => isFileOp(cond().op);
  const update = (patch: Partial<Cond>) => props.onChange(buildCondition({ ...cond(), ...patch }));
  const needsValue = () => !['isEmpty', '!isEmpty'].includes(cond().op);

  const changeProp = (id: string) => {
    const c = categoryOf(props.app, props.ctl, id);
    const ops = opsFor(c);
    const op = ops.some((o) => o.op === cond().op) ? cond().op : ops[0].op;
    update({ prop: id, op, kind: KIND[c], value: c === 'bool' ? 'true' : cond().value });
  };
  const changeOp = (op: CondOp) => {
    if (isFileOp(op)) update({ op, prop: '', kind: 'text' });
    else if (fileOp()) update({ op, prop: 'file.name', kind: 'text' });
    else update({ op });
  };

  return (
    <div class="db-cond" classList={{ 'is-compact': props.compact }}>
      <Show
        when={parsed() && !raw()}
        fallback={
          <div class="db-cond-raw">
            <input
              class="db-input db-code"
              value={props.expr}
              placeholder='e.g. price > 2 && status != "Done"'
              spellcheck={false}
              aria-label="Filter expression"
              data-autofocus
              onChange={(e) => props.onChange(e.currentTarget.value)}
            />
          </div>
        }
      >
        <Show when={!fileOp()} fallback={<span class="db-fixed">File</span>}>
          <PropertySelect ctl={props.ctl} value={cond().prop} onChange={changeProp} label="Property" />
        </Show>
        <select class="db-select" aria-label="Operator" onChange={(e) => changeOp(e.currentTarget.value as CondOp)}>
          <For each={fileOp() ? FILE_OPS : [...opsFor(cat()), ...(cat() === 'text' ? FILE_OPS : [])]}>
            {(o) => <option value={o.op} selected={o.op === cond().op}>{o.label}</option>}
          </For>
        </select>
        <Show when={needsValue()}>
          <Show
            when={!fileOp() && cat() === 'bool'}
            fallback={
              <input
                class="db-input"
                type={!fileOp() && cat() === 'number' ? 'number' : !fileOp() && cat() === 'date' ? 'date' : 'text'}
                value={cond().value}
                aria-label="Value"
                data-autofocus
                placeholder={cond().op.includes('Tag') ? 'tag' : cond().op.includes('Folder') ? 'folder' : 'Value'}
                onChange={(e) => update({ value: e.currentTarget.value })}
                onKeyDown={(e) => e.key === 'Enter' && update({ value: e.currentTarget.value })}
              />
            }
          >
            <select class="db-select" aria-label="Value" onChange={(e) => update({ value: e.currentTarget.value, kind: 'bool' })}>
              <option value="true" selected={cond().value !== 'false'}>Checked</option>
              <option value="false" selected={cond().value === 'false'}>Unchecked</option>
            </select>
          </Show>
        </Show>
      </Show>
      <Show when={parsed()}>
        <button type="button" class="db-icon-btn" classList={{ 'is-active': raw() }} aria-label="Edit as expression" title="Edit as expression" onClick={() => setRaw(!raw())}>
          <Icon name="code" size={14} />
        </button>
      </Show>
      <button type="button" class="db-icon-btn" aria-label="Remove filter" title="Remove filter" onClick={props.onRemove}>
        <Icon name="trash-2" size={14} />
      </button>
      <Show when={err()}>
        <div class="db-inline-error" role="alert">
          <Icon name="triangle-alert" size={13} /> {err()}
        </div>
      </Show>
    </div>
  );
}

function GroupEditor(props: { app: App; ctl: BaseController; node: Extract<FNode, { type: 'group' }>; path: number[]; apply: (path: number[], fn: (n: FNode) => FNode | null) => void; root?: boolean }) {
  const defaultCond = (): string => buildCondition({ prop: 'file.name', op: 'contains', value: '', kind: 'text' });
  const add = (item: FNode) => props.apply(props.path, (n) => ({ ...(n as typeof props.node), items: [...(n as typeof props.node).items, item] }));
  return (
    <div class="db-filter-group" classList={{ 'is-nested': !props.root }}>
      <div class="db-filter-group-head">
        <select class="db-select" aria-label="Match" onChange={(e) => props.apply(props.path, (n) => ({ ...(n as typeof props.node), op: e.currentTarget.value as 'and' | 'or' | 'not' }))}>
          <option value="and" selected={props.node.op === 'and'}>All of these are true</option>
          <option value="or" selected={props.node.op === 'or'}>Any of these is true</option>
          <option value="not" selected={props.node.op === 'not'}>None of these is true</option>
        </select>
        <Show when={!props.root}>
          <button type="button" class="db-icon-btn" aria-label="Remove group" onClick={() => props.apply(props.path, () => null)}>
            <Icon name="trash-2" size={14} />
          </button>
        </Show>
      </div>
      <For each={props.node.items}>
        {(item, i) =>
          item.type === 'expr' ? (
            <ConditionEditor
              app={props.app}
              ctl={props.ctl}
              expr={item.expr}
              onChange={(expr) => props.apply([...props.path, i()], () => ({ type: 'expr', expr }))}
              onRemove={() => props.apply([...props.path, i()], () => null)}
            />
          ) : (
            <GroupEditor app={props.app} ctl={props.ctl} node={item} path={[...props.path, i()]} apply={props.apply} />
          )
        }
      </For>
      <div class="db-filter-actions">
        <button type="button" class="db-btn is-ghost" onClick={() => add({ type: 'expr', expr: defaultCond() })}>
          <Icon name="plus" size={14} /> Add filter rule
        </button>
        <button type="button" class="db-btn is-ghost" onClick={() => add({ type: 'expr', expr: '' })}>
          <Icon name="code" size={14} /> Add expression
        </button>
        <button type="button" class="db-btn is-ghost" onClick={() => add({ type: 'group', op: 'or', items: [] })}>
          <Icon name="layers" size={14} /> Add group
        </button>
      </div>
    </div>
  );
}

/** The full filter builder, for nested groups and filters shared by every view. */
export function FilterPanel(props: { app: App; ctl: BaseController; scope?: 'view' | 'all' }) {
  const [scope, setScope] = createSignal<'view' | 'all'>(props.scope ?? 'view');
  const current = () => (scope() === 'view' ? props.ctl.view()?.filters : props.ctl.def().filters);
  const root = createMemo(() => toNode(current()));
  const apply = (path: number[], fn: (n: FNode) => FNode | null) => {
    const next = mapAt(root(), path, fn);
    const filter = fromNodeKeepingBlank(next);
    const target = scope();
    props.ctl.edit((d) => {
      const holder = target === 'view' ? d.views[Math.min(props.ctl.viewIndex(), d.views.length - 1)] : d;
      if (!holder) return;
      if (filter === undefined) delete holder.filters;
      else holder.filters = filter;
    });
  };
  return (
    <div class="db-panel">
      <div class="db-segment" role="tablist">
        <button type="button" role="tab" aria-selected={scope() === 'view'} classList={{ 'is-active': scope() === 'view' }} onClick={() => setScope('view')}>
          This view
        </button>
        <button type="button" role="tab" aria-selected={scope() === 'all'} classList={{ 'is-active': scope() === 'all' }} onClick={() => setScope('all')}>
          All views
        </button>
      </div>
      <GroupEditor app={props.app} ctl={props.ctl} node={root() as Extract<FNode, { type: 'group' }>} path={[]} apply={apply} root />
    </div>
  );
}

/** Like fromNode, but keeps a blank expression row so the user can type into it. */
function fromNodeKeepingBlank(n: FNode): ReturnType<typeof fromNode> {
  const blank = (x: FNode): FNode => (x.type === 'expr' ? { type: 'expr', expr: x.expr || ' ' } : { ...x, items: x.items.map(blank) });
  return fromNode(blank(n));
}

// ---- sort and group ----

export function SortPanel(props: { ctl: BaseController }) {
  const rules = () => props.ctl.view()?.sort ?? [];
  const [drag, setDrag] = createSignal<number | null>(null);
  const set = (next: { property: string; direction: 'ASC' | 'DESC' }[]) =>
    props.ctl.editView((v) => {
      if (next.length) v.sort = next;
      else delete v.sort;
    });
  return (
    <div class="db-panel">
      <Show when={rules().length === 0}>
        <div class="db-pop-empty">Pages are sorted by name. Add a sort to change the order.</div>
      </Show>
      <For each={rules()}>
        {(rule, i) => (
          <div
            class="db-sort-row"
            draggable={true}
            onDragStart={() => setDrag(i())}
            onDragOver={(e) => e.preventDefault()}
            onDrop={() => {
              const from = drag();
              setDrag(null);
              if (from === null || from === i()) return;
              const next = [...rules()];
              const [m] = next.splice(from, 1);
              next.splice(i(), 0, m);
              set(next);
            }}
          >
            <Icon name="grip-vertical" size={14} class="db-grip" />
            <PropertySelect ctl={props.ctl} value={rule.property} label="Sort property" onChange={(id) => set(rules().map((r, j) => (j === i() ? { ...r, property: id } : r)))} />
            <select class="db-select" aria-label="Direction" onChange={(e) => set(rules().map((r, j) => (j === i() ? { ...r, direction: e.currentTarget.value as 'ASC' | 'DESC' } : r)))}>
              <option value="ASC" selected={rule.direction === 'ASC'}>Ascending</option>
              <option value="DESC" selected={rule.direction === 'DESC'}>Descending</option>
            </select>
            <button type="button" class="db-icon-btn" aria-label="Remove sort" onClick={() => set(rules().filter((_, j) => j !== i()))}>
              <Icon name="x" size={14} />
            </button>
          </div>
        )}
      </For>
      <div class="db-filter-actions">
        <button type="button" class="db-btn is-ghost" onClick={() => set([...rules(), { property: props.ctl.result()?.columns.find((c) => !rules().some((r) => r.property === c.id))?.id ?? 'file.name', direction: 'ASC' }])}>
          <Icon name="plus" size={14} /> Add sort
        </button>
        <Show when={rules().length > 0}>
          <button type="button" class="db-btn is-ghost is-danger" onClick={() => set([])}>
            <Icon name="trash-2" size={14} /> Delete sort
          </button>
        </Show>
      </div>
    </div>
  );
}

export function GroupPanel(props: { ctl: BaseController }) {
  const g = () => props.ctl.view()?.groupBy;
  return (
    <div class="db-panel">
      <div class="db-field-row">
        <span class="db-field-label">Group by</span>
        <PropertySelect
          ctl={props.ctl}
          value={g()?.property ?? ''}
          allowNone
          label="Group by"
          onChange={(id) =>
            props.ctl.editView((v) => {
              if (!id) {
                delete v.groupBy;
                delete v.groupOrder;
              } else v.groupBy = { property: id, direction: v.groupBy?.direction ?? 'ASC' };
            })
          }
        />
      </div>
      <Show when={g()}>
        <div class="db-field-row">
          <span class="db-field-label">Order</span>
          <select class="db-select" aria-label="Group order" onChange={(e) => props.ctl.editView((v) => v.groupBy && (v.groupBy.direction = e.currentTarget.value as 'ASC' | 'DESC'))}>
            <option value="ASC" selected={g()!.direction === 'ASC'}>Ascending</option>
            <option value="DESC" selected={g()!.direction === 'DESC'}>Descending</option>
          </select>
        </div>
      </Show>
    </div>
  );
}

// ---- properties and layout ----

export function PropertiesPanel(props: { app: App; ctl: BaseController }) {
  const [fname, setFname] = createSignal('');
  const [fexpr, setFexpr] = createSignal('');
  const [drag, setDrag] = createSignal<string | null>(null);
  const [adding, setAdding] = createSignal<HTMLElement | null>(null);
  const order = () => props.ctl.result()?.columns.map((c) => c.id) ?? props.ctl.view()?.order ?? [];
  const label = (id: string) => props.ctl.result()?.columns.find((c) => c.id === id)?.label ?? props.ctl.availableProperties().find((p) => p.id === id)?.label ?? id.replace(/^note\./, '');
  const typeIcon = (id: string): string => {
    const { kind, name } = parsePropertyId(id);
    return TYPE_ICONS[columnType(props.app, props.ctl.view(), { id, kind, name, label: name }) as ColumnType];
  };
  const hidden = createMemo(() => props.ctl.availableProperties().filter((p) => !order().includes(p.id)).slice(0, 200));
  const setOrder = (ids: string[]) => props.ctl.editView((v) => (v.order = ids));
  const addFormula = () => {
    const name = fname().trim().replace(/[^\w]/g, '_');
    const expr = fexpr().trim();
    if (!name || !expr || compileExpression(expr).error) return;
    props.ctl.edit((d) => {
      d.formulas[name] = expr;
      const v = d.views[Math.min(props.ctl.viewIndex(), d.views.length - 1)];
      if (v) v.order = [...(v.order ?? ['file.name']), `formula.${name}`];
    });
    setFname('');
    setFexpr('');
  };
  const view = () => props.ctl.view();
  const type = () => view()?.type;
  const cardSize = () => {
    const n = typeof view()?.cardSize === 'number' ? (view()!.cardSize as number) : 240;
    return CARD_SIZES.reduce((best, s) => (Math.abs(s.px - n) < Math.abs(best.px - n) ? s : best)).id;
  };
  return (
    <div class="db-panel db-props-panel">
      <div class="db-pop-caption">Shown in this view</div>
      <div class="db-prop-list">
        <For each={order()}>
          {(id) => (
            <div
              class="db-prop-row"
              classList={{ 'is-dragging': drag() === id }}
              draggable={true}
              onDragStart={(e) => {
                setDrag(id);
                if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
              }}
              onDragEnd={() => setDrag(null)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const from = drag();
                setDrag(null);
                if (!from || from === id) return;
                const ids = order().filter((x) => x !== from);
                ids.splice(ids.indexOf(id), 0, from);
                setOrder(ids);
              }}
            >
              <Icon name="grip-vertical" size={14} class="db-grip" />
              <Icon name={typeIcon(id)} size={14} class="db-prop-icon" />
              <span class="db-prop-name">{label(id)}</span>
              <button type="button" class="db-icon-btn" aria-label={`Hide ${label(id)}`} title="Hide" disabled={order().length <= 1} onClick={() => setOrder(order().filter((x) => x !== id))}>
                <Icon name="eye" size={14} />
              </button>
            </div>
          )}
        </For>
      </div>
      <Show when={hidden().length > 0}>
        <div class="db-pop-caption">Hidden</div>
        <div class="db-prop-list is-hidden-list">
          <For each={hidden()}>
            {(p) => (
              <div class="db-prop-row is-hidden">
                <Icon name={typeIcon(p.id)} size={14} class="db-prop-icon" />
                <span class="db-prop-name">{p.label}</span>
                <button type="button" class="db-icon-btn" aria-label={`Show ${p.label}`} title="Show" onClick={() => setOrder([...order(), p.id])}>
                  <Icon name="eye-off" size={14} />
                </button>
              </div>
            )}
          </For>
        </div>
      </Show>
      <button type="button" class="db-btn is-ghost" onClick={(e) => setAdding(e.currentTarget)}>
        <Icon name="plus" size={14} /> New property
      </button>
      <Show when={adding()}>
        {(el) => <PropertyPicker app={props.app} ctl={props.ctl} anchor={el()} title="Add a property" exclude={order()} onPick={(id) => setOrder([...order(), id])} onClose={() => setAdding(null)} />}
      </Show>

      <div class="db-pop-sep" />
      <div class="db-pop-caption">Formulas</div>
      <For each={Object.entries(props.ctl.def().formulas)}>
        {([name, expr]) => (
          <div class="db-formula-row">
            <span class="db-fixed db-code">{name}</span>
            <input class="db-input db-code" value={expr} spellcheck={false} aria-label={`Formula ${name}`} onChange={(e) => props.ctl.edit((d) => { d.formulas[name] = e.currentTarget.value; })} />
            <button
              type="button"
              class="db-icon-btn"
              aria-label={`Delete formula ${name}`}
              onClick={() => props.ctl.edit((d) => {
                delete d.formulas[name];
                for (const v of d.views) if (v.order) v.order = v.order.filter((x) => x !== `formula.${name}`);
              })}
            >
              <Icon name="trash-2" size={14} />
            </button>
          </div>
        )}
      </For>
      <div class="db-formula-row">
        <input class="db-input db-formula-name" placeholder="Name" aria-label="Formula name" value={fname()} onInput={(e) => setFname(e.currentTarget.value)} />
        <input
          class="db-input db-code"
          placeholder="price * 2"
          aria-label="Formula expression"
          spellcheck={false}
          value={fexpr()}
          onInput={(e) => setFexpr(e.currentTarget.value)}
          onKeyDown={(e) => e.key === 'Enter' && addFormula()}
        />
        <button type="button" class="db-btn" onClick={addFormula}>
          Add
        </button>
      </div>
      <Show when={fexpr() && compileExpression(fexpr()).error}>
        <div class="db-inline-error" role="alert">
          <Icon name="triangle-alert" size={13} /> {compileExpression(fexpr()).error}
        </div>
      </Show>

      <div class="db-pop-sep" />
      <div class="db-pop-caption">New notes</div>
      <LayoutField label="Template">
        <TemplatePicker app={props.app} label="Choose view template" value={tesseraOptions(view()).template ?? ''} empty="Use default rules" onChange={(path) => props.ctl.editView((v) => editTessera(v, (t) => { t.template = path; }))} />
      </LayoutField>
      <Show when={tesseraOptions(view()).template}>
        <button type="button" class="db-btn" onClick={() => props.ctl.editView((v) => editTessera(v, (t) => { delete t.template; }))}>Use default rules</button>
      </Show>
      <Show when={type() === 'cards'}>
        <div class="db-pop-sep" />
        <div class="db-pop-caption">Gallery</div>
        <LayoutField label="Card size">
          <div class="db-segment">
            <For each={CARD_SIZES}>
              {(s) => (
                <button type="button" classList={{ 'is-active': cardSize() === s.id }} aria-pressed={cardSize() === s.id} onClick={() => props.ctl.editView((v) => (v.cardSize = s.px))}>
                  {s.label}
                </button>
              )}
            </For>
          </div>
        </LayoutField>
        <LayoutField label="Card cover">
          <PropertySelect ctl={props.ctl} allowNone value={typeof view()?.image === 'string' ? (view()!.image as string) : ''} label="Card cover" onChange={(id) => props.ctl.editView((v) => (id ? (v.image = id) : delete v.image))} />
        </LayoutField>
        <LayoutField label="Fit image">
          <select class="db-select" aria-label="Fit image" onChange={(e) => props.ctl.editView((v) => (v.imageFit = e.currentTarget.value))}>
            <option value="cover" selected={view()?.imageFit !== 'contain'}>Fill the cover</option>
            <option value="contain" selected={view()?.imageFit === 'contain'}>Show the whole image</option>
          </select>
        </LayoutField>
      </Show>
      <Show when={type() === 'list'}>
        <div class="db-pop-sep" />
        <div class="db-pop-caption">List</div>
        <LayoutField label="Markers">
          <select class="db-select" aria-label="Markers" onChange={(e) => props.ctl.editView((v) => (v.markers = e.currentTarget.value))}>
            <option value="none" selected={!view()?.markers || view()?.markers === 'none'}>None</option>
            <option value="bullets" selected={view()?.markers === 'bullets'}>Bullets</option>
            <option value="numbers" selected={view()?.markers === 'numbers'}>Numbers</option>
          </select>
        </LayoutField>
      </Show>
      <Show when={type() === 'table' || !type()}>
        <div class="db-pop-sep" />
        <div class="db-pop-caption">Table</div>
        <LayoutField label="Row height">
          <select class="db-select" aria-label="Row height" onChange={(e) => props.ctl.editView((v) => (v.rowHeight = e.currentTarget.value))}>
            <For each={['short', 'medium', 'tall', 'extra tall']}>{(h) => <option value={h} selected={(view()?.rowHeight ?? 'medium') === h}>{h[0].toUpperCase() + h.slice(1)}</option>}</For>
          </select>
        </LayoutField>
      </Show>
    </div>
  );
}

function LayoutField(props: { label: string; children: JSX.Element }) {
  return (
    <div class="db-field-row">
      <span class="db-field-label">{props.label}</span>
      {props.children}
    </div>
  );
}

// ---- bulk edit ----

/** Sets one property on every selected page. */
export function BulkEditPopover(props: { app: App; ctl: BaseController; anchor: HTMLElement; paths: string[]; infos: ColumnInfo[]; onClose: () => void }) {
  const editable = () => props.infos.filter((i) => i.col.kind === 'note' && !['formula', 'links', 'file'].includes(i.type));
  const [target, setTarget] = createSignal<ColumnInfo | null>(null);
  const [value, setValue] = createSignal('');
  const apply = async () => {
    const t = target();
    if (!t) return;
    const v = t.type === 'checkbox' ? value() === 'true' : parseForType(t.type, value());
    if (v === null) {
      props.app.ui.notice('That value does not fit this property', { kind: 'error' });
      return;
    }
    await Promise.all(
      props.paths.map((p) =>
        props.app.files.processFrontmatter(p, (fm) => {
          setProp(fm, t.col.name, v);
        }),
      ),
    ).catch((e: Error) => props.app.ui.notice(`Could not update: ${e.message}`, { kind: 'error' }));
    props.onClose();
  };
  return (
    <Popover anchor={props.anchor} onClose={props.onClose} label="Edit property" class="db-menu db-bulk-pop">
      <Show
        when={target()}
        fallback={
          <>
            <div class="db-pop-caption">Edit a property on {props.paths.length} pages</div>
            <For each={editable()}>
              {(i) => <PopItem icon={<Icon name={TYPE_ICONS[i.type]} size={15} />} label={i.col.label} onSelect={() => setTarget(i)} />}
            </For>
            <Show when={!editable().length}>
              <div class="db-pop-empty">No editable properties in this view</div>
            </Show>
          </>
        }
      >
        {(t) => (
          <div class="db-panel">
            <div class="db-pop-caption">Set {t().col.label} on {props.paths.length} pages</div>
            <Show
              when={t().type === 'checkbox'}
              fallback={
                <input
                  class="db-input"
                  value={value()}
                  data-autofocus
                  aria-label="New value"
                  placeholder={t().type === 'multiselect' || t().type === 'tags' ? 'Comma-separated values' : t().type === 'date' ? 'YYYY-MM-DD' : 'Empty clears the property'}
                  onInput={(e) => setValue(e.currentTarget.value)}
                  onKeyDown={(e) => e.key === 'Enter' && void apply()}
                />
              }
            >
              <select class="db-select" aria-label="New value" onChange={(e) => setValue(e.currentTarget.value)}>
                <option value="true">Checked</option>
                <option value="false" selected>Unchecked</option>
              </select>
            </Show>
            <div class="db-pop-actions">
              <button type="button" class="db-btn is-ghost" onClick={() => setTarget(null)}>
                Back
              </button>
              <button type="button" class="db-btn is-primary" onClick={() => void apply()}>
                Apply
              </button>
            </div>
          </div>
        )}
      </Show>
    </Popover>
  );
}

