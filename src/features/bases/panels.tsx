import { createMemo, createSignal, For, Show, type JSX } from 'solid-js';
import { Icon } from '@/ui/primitives';
import type { BaseController } from './controller';
import { compileExpression } from './engine';
import {
  buildCondition, fromNode, mapAt, parseCondition, toNode,
  type Cond, type CondOp, type FNode, type LiteralKind,
} from './engine/filterModel';

type Opt = { id: string; label: string };

function PropertySelect(props: { ctl: BaseController; value: string; onChange: (id: string) => void; allowNone?: boolean; label: string; disabled?: boolean }) {
  const options = createMemo<Opt[]>(() => {
    const base = props.ctl.availableProperties().map((p) => ({ id: p.id, label: p.label }));
    if (props.value && !base.some((o) => o.id === props.value)) base.push({ id: props.value, label: props.value.replace(/^note\./, '') });
    return base;
  });
  return (
    <select class="bs-select" aria-label={props.label} disabled={props.disabled} value={props.value} onChange={(e) => props.onChange(e.currentTarget.value)}>
      <Show when={props.allowNone}>
        <option value="" selected={props.value === ''}>None</option>
      </Show>
      <For each={options()}>{(o) => <option value={o.id} selected={o.id === props.value}>{o.label}</option>}</For>
    </select>
  );
}

// ---- filters ----

type Category = 'text' | 'number' | 'date' | 'bool' | 'list';

function categoryOf(ctl: BaseController, prop: string): Category {
  if (prop === 'file.size') return 'number';
  if (prop === 'file.ctime' || prop === 'file.mtime') return 'date';
  if (prop === 'file.tags' || prop === 'file.links' || prop === 'file.embeds' || prop === 'file.backlinks') return 'list';
  if (prop.startsWith('file.') || prop.startsWith('formula.')) return 'text';
  const t = ctl.propertyType(prop.replace(/^note\./, ''));
  if (t === 'number') return 'number';
  if (t === 'date' || t === 'datetime') return 'date';
  if (t === 'checkbox') return 'bool';
  if (t === 'multitext' || t === 'tags' || t === 'aliases') return 'list';
  return 'text';
}

const KIND: Record<Category, LiteralKind> = { text: 'text', number: 'number', date: 'date', bool: 'bool', list: 'text' };

function opsFor(cat: Category): { op: CondOp; label: string }[] {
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
  { op: 'hasTag', label: 'file has tag' }, { op: '!hasTag', label: 'file does not have tag' },
  { op: 'inFolder', label: 'file is in folder' }, { op: '!inFolder', label: 'file is not in folder' },
];

function ConditionRow(props: { ctl: BaseController; expr: string; onChange: (expr: string) => void; onRemove: () => void }) {
  const parsed = createMemo(() => parseCondition(props.expr));
  const [raw, setRaw] = createSignal(false);
  const err = createMemo(() => compileExpression(props.expr).error);
  const cond = () => parsed()!;
  const cat = () => categoryOf(props.ctl, cond().prop);
  const fileOp = () => cond().op === 'hasTag' || cond().op === '!hasTag' || cond().op === 'inFolder' || cond().op === '!inFolder';
  const update = (patch: Partial<Cond>) => props.onChange(buildCondition({ ...cond(), ...patch }));
  const needsValue = () => !['isEmpty', '!isEmpty'].includes(cond().op);

  const changeProp = (id: string) => {
    const c = categoryOf(props.ctl, id);
    const ops = opsFor(c);
    const op = ops.some((o) => o.op === cond().op) ? cond().op : ops[0].op;
    update({ prop: id, op, kind: KIND[c], value: c === cond().prop ? cond().value : c === 'bool' ? 'true' : '' });
  };
  const changeOp = (op: CondOp) => {
    if (op === 'hasTag' || op === '!hasTag' || op === 'inFolder' || op === '!inFolder') update({ op, prop: '', kind: 'text' });
    else if (fileOp()) update({ op, prop: 'file.name', kind: 'text' });
    else update({ op });
  };

  return (
    <div class="bs-filter-row">
      <Show
        when={parsed() && !raw()}
        fallback={
          <div class="bs-raw-wrap">
            <input
              class="bs-input bs-raw"
              value={props.expr}
              placeholder='e.g. price > 2 && status != "Done"'
              spellcheck={false}
              aria-label="Filter expression"
              onChange={(e) => props.onChange(e.currentTarget.value)}
            />
            <Show when={err()}>
              <div class="bs-error-text">{err()}</div>
            </Show>
          </div>
        }
      >
        <Show when={!fileOp()} fallback={<span class="bs-fixed-prop">file</span>}>
          <PropertySelect ctl={props.ctl} value={cond().prop} onChange={changeProp} label="Property" />
        </Show>
        <select class="bs-select" aria-label="Operator" onChange={(e) => changeOp(e.currentTarget.value as CondOp)}>
          <For each={fileOp() ? FILE_OPS : [...opsFor(cat()), ...(cat() === 'text' ? FILE_OPS : [])]}>
            {(o) => <option value={o.op} selected={o.op === cond().op}>{o.label}</option>}
          </For>
        </select>
        <Show when={needsValue()}>
          <Show
            when={!fileOp() && cat() === 'bool'}
            fallback={
              <input
                class="bs-input"
                type={!fileOp() && cat() === 'number' ? 'number' : !fileOp() && cat() === 'date' ? 'date' : 'text'}
                value={cond().value}
                aria-label="Value"
                placeholder={cond().op === 'hasTag' || cond().op === '!hasTag' ? 'tag' : cond().op === 'inFolder' || cond().op === '!inFolder' ? 'folder' : 'value'}
                onChange={(e) => update({ value: e.currentTarget.value })}
              />
            }
          >
            <select class="bs-select" aria-label="Value" onChange={(e) => update({ value: e.currentTarget.value, kind: 'bool' })}>
              <option value="true" selected={cond().value !== 'false'}>true</option>
              <option value="false" selected={cond().value === 'false'}>false</option>
            </select>
          </Show>
        </Show>
      </Show>
      <Show when={parsed()}>
        <button type="button" class="bs-icon-btn" classList={{ 'is-active': raw() }} aria-label="Edit as expression" title="Edit as expression" onClick={() => setRaw(!raw())}>
          <Icon name="code" size={14} />
        </button>
      </Show>
      <button type="button" class="bs-icon-btn" aria-label="Remove filter" onClick={props.onRemove}>
        <Icon name="x" size={14} />
      </button>
    </div>
  );
}

function GroupEditor(props: { ctl: BaseController; node: Extract<FNode, { type: 'group' }>; path: number[]; apply: (path: number[], fn: (n: FNode) => FNode | null) => void; root?: boolean }) {
  const defaultCond = (): string => buildCondition({ prop: 'file.name', op: 'contains', value: '', kind: 'text' });
  return (
    <div class="bs-filter-group" classList={{ 'is-nested': !props.root }}>
      <div class="bs-filter-group-head">
        <select class="bs-select" aria-label="Match" onChange={(e) => props.apply(props.path, (n) => ({ ...(n as typeof props.node), op: e.currentTarget.value as 'and' | 'or' | 'not' }))}>
          <option value="and" selected={props.node.op === 'and'}>All of the following are true</option>
          <option value="or" selected={props.node.op === 'or'}>Any of the following are true</option>
          <option value="not" selected={props.node.op === 'not'}>None of the following are true</option>
        </select>
        <Show when={!props.root}>
          <button type="button" class="bs-icon-btn" aria-label="Remove group" onClick={() => props.apply(props.path, () => null)}>
            <Icon name="trash-2" size={14} />
          </button>
        </Show>
      </div>
      <For each={props.node.items}>
        {(item, i) =>
          item.type === 'expr' ? (
            <ConditionRow
              ctl={props.ctl}
              expr={item.expr}
              onChange={(expr) => props.apply([...props.path, i()], () => ({ type: 'expr', expr }))}
              onRemove={() => props.apply([...props.path, i()], () => null)}
            />
          ) : (
            <GroupEditor ctl={props.ctl} node={item} path={[...props.path, i()]} apply={props.apply} />
          )
        }
      </For>
      <div class="bs-filter-actions">
        <button type="button" class="bs-btn" onClick={() => props.apply(props.path, (n) => ({ ...(n as typeof props.node), items: [...(n as typeof props.node).items, { type: 'expr', expr: defaultCond() }] }))}>
          <Icon name="plus" size={14} /> Add filter
        </button>
        <button type="button" class="bs-btn" onClick={() => props.apply(props.path, (n) => ({ ...(n as typeof props.node), items: [...(n as typeof props.node).items, { type: 'expr', expr: '' }] }))}>
          <Icon name="code" size={14} /> Add advanced filter
        </button>
        <button type="button" class="bs-btn" onClick={() => props.apply(props.path, (n) => ({ ...(n as typeof props.node), items: [...(n as typeof props.node).items, { type: 'group', op: 'or', items: [] }] }))}>
          <Icon name="plus" size={14} /> Add group
        </button>
      </div>
    </div>
  );
}

export function FilterPanel(props: { ctl: BaseController }) {
  const [scope, setScope] = createSignal<'view' | 'all'>('view');
  const current = () => (scope() === 'view' ? props.ctl.view()?.filters : props.ctl.def().filters);
  const root = createMemo(() => toNode(current()));
  // An empty advanced row would vanish on every edit, so the tree keeps blank rows until saved.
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
    <div class="bs-panel-body">
      <div class="bs-segment" role="tablist">
        <button type="button" role="tab" aria-selected={scope() === 'view'} classList={{ 'is-active': scope() === 'view' }} onClick={() => setScope('view')}>
          This view
        </button>
        <button type="button" role="tab" aria-selected={scope() === 'all'} classList={{ 'is-active': scope() === 'all' }} onClick={() => setScope('all')}>
          All views
        </button>
      </div>
      <GroupEditor ctl={props.ctl} node={root() as Extract<FNode, { type: 'group' }>} path={[]} apply={apply} root />
    </div>
  );
}

/** Like fromNode, but keeps a blank advanced row so the user can type into it. */
function fromNodeKeepingBlank(n: FNode): ReturnType<typeof fromNode> {
  const blank = (x: FNode): FNode => (x.type === 'expr' ? { type: 'expr', expr: x.expr || ' ' } : { ...x, items: x.items.map(blank) });
  return fromNode(blank(n));
}

// ---- sort, group, properties ----

export function SortPanel(props: { ctl: BaseController }) {
  const rules = () => props.ctl.view()?.sort ?? [];
  const set = (next: { property: string; direction: 'ASC' | 'DESC' }[]) =>
    props.ctl.editView((v) => {
      if (next.length) v.sort = next;
      else delete v.sort;
    });
  return (
    <div class="bs-panel-body">
      <Show when={rules().length === 0}>
        <div class="bs-muted">Sorted by file name. Add a rule to change the order.</div>
      </Show>
      <For each={rules()}>
        {(rule, i) => (
          <div class="bs-filter-row">
            <PropertySelect ctl={props.ctl} value={rule.property} label="Sort property" onChange={(id) => set(rules().map((r, j) => (j === i() ? { ...r, property: id } : r)))} />
            <select class="bs-select" aria-label="Direction" onChange={(e) => set(rules().map((r, j) => (j === i() ? { ...r, direction: e.currentTarget.value as 'ASC' | 'DESC' } : r)))}>
              <option value="ASC" selected={rule.direction === 'ASC'}>Ascending</option>
              <option value="DESC" selected={rule.direction === 'DESC'}>Descending</option>
            </select>
            <button type="button" class="bs-icon-btn" aria-label="Remove sort" onClick={() => set(rules().filter((_, j) => j !== i()))}>
              <Icon name="x" size={14} />
            </button>
          </div>
        )}
      </For>
      <button type="button" class="bs-btn" onClick={() => set([...rules(), { property: props.ctl.result()?.columns[0]?.id ?? 'file.name', direction: 'ASC' }])}>
        <Icon name="plus" size={14} /> Add sort
      </button>
    </div>
  );
}

export function GroupPanel(props: { ctl: BaseController }) {
  const g = () => props.ctl.view()?.groupBy;
  return (
    <div class="bs-panel-body">
      <div class="bs-filter-row">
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
        <Show when={g()}>
          <select class="bs-select" aria-label="Group direction" onChange={(e) => props.ctl.editView((v) => v.groupBy && (v.groupBy.direction = e.currentTarget.value as 'ASC' | 'DESC'))}>
            <option value="ASC" selected={g()!.direction === 'ASC'}>Ascending</option>
            <option value="DESC" selected={g()!.direction === 'DESC'}>Descending</option>
          </select>
        </Show>
      </div>
    </div>
  );
}

export function PropertiesPanel(props: { ctl: BaseController }) {
  const [fname, setFname] = createSignal('');
  const [fexpr, setFexpr] = createSignal('');
  const order = () => props.ctl.result()?.columns.map((c) => c.id) ?? [];
  const label = (id: string) => props.ctl.result()?.columns.find((c) => c.id === id)?.label ?? id.replace(/^(note|file)\./, (m) => (m === 'file.' ? 'file ' : ''));
  const hidden = createMemo(() => props.ctl.availableProperties().filter((p) => !order().includes(p.id)));
  const setOrder = (ids: string[]) => props.ctl.editView((v) => (v.order = ids));
  const move = (i: number, d: number) => {
    const ids = [...order()];
    const j = i + d;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    setOrder(ids);
  };
  const addFormula = () => {
    const name = fname().trim().replace(/[^\w]/g, '_');
    const expr = fexpr().trim();
    if (!name || !expr) return;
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
  return (
    <div class="bs-panel-body">
      <div class="bs-subhead">Shown</div>
      <For each={order()}>
        {(id, i) => (
          <div class="bs-prop-row">
            <button type="button" class="bs-icon-btn" aria-label={`Hide ${label(id)}`} onClick={() => setOrder(order().filter((x) => x !== id))}>
              <Icon name="eye" size={14} />
            </button>
            <span class="bs-prop-name">{label(id)}</span>
            <button type="button" class="bs-icon-btn" aria-label="Move up" disabled={i() === 0} onClick={() => move(i(), -1)}>
              <Icon name="arrow-up" size={14} />
            </button>
            <button type="button" class="bs-icon-btn" aria-label="Move down" disabled={i() === order().length - 1} onClick={() => move(i(), 1)}>
              <Icon name="arrow-down" size={14} />
            </button>
          </div>
        )}
      </For>
      <div class="bs-subhead">Hidden</div>
      <div class="bs-prop-hidden">
        <For each={hidden()}>
          {(p) => (
            <div class="bs-prop-row">
              <button type="button" class="bs-icon-btn" aria-label={`Show ${p.label}`} onClick={() => setOrder([...order(), p.id])}>
                <Icon name="eye-off" size={14} />
              </button>
              <span class="bs-prop-name">{p.label}</span>
              <Show when={p.kind === 'formula'}>
                <button
                  type="button"
                  class="bs-icon-btn"
                  aria-label={`Delete ${p.label}`}
                  onClick={() => props.ctl.edit((d) => { delete d.formulas[p.id.slice(8)]; })}
                >
                  <Icon name="trash-2" size={14} />
                </button>
              </Show>
            </div>
          )}
        </For>
      </div>
      <div class="bs-subhead">Formulas</div>
      <For each={Object.entries(props.ctl.def().formulas)}>
        {([name, expr]) => (
          <div class="bs-filter-row">
            <span class="bs-fixed-prop">{name}</span>
            <input class="bs-input bs-raw" value={expr} spellcheck={false} aria-label={`Formula ${name}`} onChange={(e) => props.ctl.edit((d) => { d.formulas[name] = e.currentTarget.value; })} />
            <button type="button" class="bs-icon-btn" aria-label={`Delete formula ${name}`} onClick={() => props.ctl.edit((d) => {
              delete d.formulas[name];
              for (const v of d.views) if (v.order) v.order = v.order.filter((x) => x !== `formula.${name}`);
            })}>
              <Icon name="trash-2" size={14} />
            </button>
          </div>
        )}
      </For>
      <div class="bs-filter-row">
        <input class="bs-input bs-formula-name" placeholder="Name" aria-label="Formula name" value={fname()} onInput={(e) => setFname(e.currentTarget.value)} />
        <input
          class="bs-input bs-raw"
          placeholder="Expression, e.g. price * 2"
          aria-label="Formula expression"
          spellcheck={false}
          value={fexpr()}
          onInput={(e) => setFexpr(e.currentTarget.value)}
          onKeyDown={(e) => e.key === 'Enter' && addFormula()}
        />
        <button type="button" class="bs-btn" onClick={addFormula}>
          <Icon name="plus" size={14} /> Add formula
        </button>
      </div>
      <Show when={fexpr() && compileExpression(fexpr()).error}>
        <div class="bs-error-text">{compileExpression(fexpr()).error}</div>
      </Show>
      <Show when={type() === 'cards'}>
        <div class="bs-subhead">Cards</div>
        <LayoutField label="Cover image property">
          <PropertySelect ctl={props.ctl} allowNone value={typeof view()?.image === 'string' ? (view()!.image as string) : ''} label="Cover image property" onChange={(id) => props.ctl.editView((v) => (id ? (v.image = id) : delete v.image))} />
        </LayoutField>
        <LayoutField label="Image fit">
          <select class="bs-select" aria-label="Image fit" onChange={(e) => props.ctl.editView((v) => (v.imageFit = e.currentTarget.value))}>
            <option value="cover" selected={view()?.imageFit !== 'contain'}>Cover</option>
            <option value="contain" selected={view()?.imageFit === 'contain'}>Contain</option>
          </select>
        </LayoutField>
        <LayoutField label="Card width">
          <input class="bs-input" type="number" min="120" max="600" step="10" aria-label="Card width" value={typeof view()?.cardSize === 'number' ? (view()!.cardSize as number) : 220} onChange={(e) => props.ctl.editView((v) => (v.cardSize = Number(e.currentTarget.value) || 220))} />
        </LayoutField>
      </Show>
      <Show when={type() === 'list'}>
        <div class="bs-subhead">List</div>
        <LayoutField label="Markers">
          <select class="bs-select" aria-label="Markers" onChange={(e) => props.ctl.editView((v) => (v.markers = e.currentTarget.value))}>
            <option value="bullets" selected={!view()?.markers || view()?.markers === 'bullets'}>Bullets</option>
            <option value="numbers" selected={view()?.markers === 'numbers'}>Numbers</option>
            <option value="none" selected={view()?.markers === 'none'}>None</option>
          </select>
        </LayoutField>
        <LayoutField label="Separator">
          <input class="bs-input" aria-label="Separator" value={typeof view()?.separator === 'string' ? (view()!.separator as string) : ', '} onChange={(e) => props.ctl.editView((v) => (v.separator = e.currentTarget.value))} />
        </LayoutField>
      </Show>
      <Show when={type() === 'table'}>
        <div class="bs-subhead">Table</div>
        <LayoutField label="Row height">
          <select class="bs-select" aria-label="Row height" onChange={(e) => props.ctl.editView((v) => (v.rowHeight = e.currentTarget.value))}>
            <For each={['short', 'medium', 'tall', 'extra tall']}>{(h) => <option value={h} selected={(view()?.rowHeight ?? 'medium') === h}>{h}</option>}</For>
          </select>
        </LayoutField>
      </Show>
    </div>
  );
}

function LayoutField(props: { label: string; children: JSX.Element }) {
  return (
    <div class="bs-filter-row">
      <span class="bs-fixed-prop bs-wide">{props.label}</span>
      {props.children}
    </div>
  );
}
