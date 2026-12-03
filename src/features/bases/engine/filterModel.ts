import type { Filter } from './baseFile';

/** Structured view of simple filter statements, so the builder UI can edit them. Anything else stays a raw expression. */
export type CondOp = '==' | '!=' | '>' | '<' | '>=' | '<=' | 'contains' | '!contains' | 'startsWith' | 'endsWith' | 'isEmpty' | '!isEmpty' | 'hasTag' | '!hasTag' | 'inFolder' | '!inFolder';
export type LiteralKind = 'text' | 'number' | 'date' | 'bool';

export interface Cond {
  /** Property id: "file.name", "note.status", "formula.x". Empty for hasTag and inFolder. */
  prop: string;
  op: CondOp;
  value: string;
  kind: LiteralKind;
}

const RESERVED = new Set(['file', 'note', 'formula', 'this', 'true', 'false', 'null', 'value', 'index', 'acc', 'values', 'if', 'now', 'today']);
const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function propExpr(id: string): string {
  if (id.startsWith('file.') || id.startsWith('formula.')) return id;
  const name = id.startsWith('note.') ? id.slice(5) : id;
  return IDENT.test(name) && !RESERVED.has(name) ? name : `note[${JSON.stringify(name)}]`;
}

const P = String.raw`(?:file|note|formula)\.[A-Za-z_]\w*|note\[\"(?:[^\"\\]|\\.)*\"\]|[A-Za-z_]\w*`;
const L = String.raw`\"(?:[^\"\\]|\\.)*\"|-?\d+(?:\.\d+)?|true|false|date\(\"[^\"]*\"\)`;

function propId(expr: string): string {
  if (expr.startsWith('file.') || expr.startsWith('formula.') || expr.startsWith('note.')) return expr;
  if (expr.startsWith('note[')) return 'note.' + (JSON.parse(expr.slice(5, -1)) as string);
  return 'note.' + expr;
}

function literal(text: string): { value: string; kind: LiteralKind } {
  if (text.startsWith('"')) return { value: JSON.parse(text) as string, kind: 'text' };
  if (text === 'true' || text === 'false') return { value: text, kind: 'bool' };
  if (text.startsWith('date(')) return { value: text.slice(6, -2), kind: 'date' };
  return { value: text, kind: 'number' };
}

export function formatLiteral(kind: LiteralKind, value: string): string {
  switch (kind) {
    case 'number': return Number.isFinite(Number(value)) && value.trim() !== '' ? String(Number(value)) : JSON.stringify(value);
    case 'date': return `date(${JSON.stringify(value)})`;
    case 'bool': return value === 'false' ? 'false' : 'true';
    default: return JSON.stringify(value);
  }
}

export function buildCondition(c: Cond): string {
  switch (c.op) {
    case 'hasTag': return `file.hasTag(${formatLiteral('text', c.value)})`;
    case '!hasTag': return `!file.hasTag(${formatLiteral('text', c.value)})`;
    case 'inFolder': return `file.inFolder(${formatLiteral('text', c.value)})`;
    case '!inFolder': return `!file.inFolder(${formatLiteral('text', c.value)})`;
    case 'isEmpty': return `${propExpr(c.prop)}.isEmpty()`;
    case '!isEmpty': return `!${propExpr(c.prop)}.isEmpty()`;
    case 'contains': return `${propExpr(c.prop)}.contains(${formatLiteral(c.kind, c.value)})`;
    case '!contains': return `!${propExpr(c.prop)}.contains(${formatLiteral(c.kind, c.value)})`;
    case 'startsWith':
    case 'endsWith': return `${propExpr(c.prop)}.${c.op}(${formatLiteral('text', c.value)})`;
    default: return `${propExpr(c.prop)} ${c.op} ${formatLiteral(c.kind, c.value)}`;
  }
}

const RE_CMP = new RegExp(`^(${P})\\s*(==|!=|>=|<=|>|<)\\s*(${L})$`);
const RE_METHOD = new RegExp(`^(!?)(${P})\\.(contains|startsWith|endsWith)\\((${L})\\)$`);
const RE_EMPTY = new RegExp(`^(!?)(${P})\\.isEmpty\\(\\)$`);
const RE_TAG = new RegExp(`^(!?)file\\.(hasTag|inFolder)\\((${L})\\)$`);

/** Reads a statement written by `buildCondition` (or by hand in the same shape). Null when it is anything else. */
export function parseCondition(expr: string): Cond | null {
  const s = expr.trim();
  let m = RE_TAG.exec(s);
  if (m) {
    const lit = literal(m[3]);
    return { prop: '', op: ((m[1] ? '!' : '') + m[2]) as CondOp, value: lit.value, kind: 'text' };
  }
  m = RE_EMPTY.exec(s);
  if (m) return { prop: propId(m[2]), op: m[1] ? '!isEmpty' : 'isEmpty', value: '', kind: 'text' };
  m = RE_METHOD.exec(s);
  if (m) {
    const op = m[3] as 'contains' | 'startsWith' | 'endsWith';
    if (m[1] && op !== 'contains') return null;
    const lit = literal(m[4]);
    return { prop: propId(m[2]), op: m[1] ? '!contains' : op, value: lit.value, kind: lit.kind };
  }
  m = RE_CMP.exec(s);
  if (m) {
    const lit = literal(m[3]);
    return { prop: propId(m[1]), op: m[2] as CondOp, value: lit.value, kind: lit.kind };
  }
  return null;
}

/** Editable tree form of a Filter. */
export type FNode = { type: 'group'; op: 'and' | 'or' | 'not'; items: FNode[] } | { type: 'expr'; expr: string };

export function toNode(f: Filter | undefined): FNode {
  const conv = (x: Filter): FNode => {
    if (typeof x === 'string') return { type: 'expr', expr: x };
    const op = 'and' in x ? 'and' : 'or' in x ? 'or' : 'not';
    return { type: 'group', op, items: ((x as Record<string, Filter[]>)[op] ?? []).map(conv) };
  };
  if (f === undefined) return { type: 'group', op: 'and', items: [] };
  const n = conv(f);
  return n.type === 'expr' ? { type: 'group', op: 'and', items: [n] } : n;
}

export function fromNode(n: FNode): Filter | undefined {
  const conv = (x: FNode): Filter | undefined => {
    if (x.type === 'expr') return x.expr.trim() ? x.expr : undefined;
    return { [x.op]: x.items.map(conv).filter((i): i is Filter => i !== undefined) } as unknown as Filter;
  };
  if (n.type === 'group' && n.items.length === 0) return undefined;
  return conv(n);
}

/** Replaces, removes (fn returns null) or edits the node at `path`, returning a new tree. */
export function mapAt(root: FNode, path: number[], fn: (n: FNode) => FNode | null): FNode {
  if (!path.length) return fn(root) ?? { type: 'group', op: 'and', items: [] };
  if (root.type !== 'group') return root;
  const [i, ...rest] = path;
  const items = root.items.flatMap((child, idx) => {
    if (idx !== i) return [child];
    const next = rest.length ? mapAt(child, rest, fn) : fn(child);
    return next ? [next] : [];
  });
  return { ...root, items };
}

export interface NewNoteDefaults {
  folder?: string;
  tags: string[];
  props: Record<string, string | number | boolean>;
}

/** Equality conditions that every row must satisfy: a new note pre-filled from them matches the view. */
export function newNoteDefaults(filters: (Filter | undefined)[]): NewNoteDefaults {
  const out: NewNoteDefaults = { tags: [], props: {} };
  const visit = (f: Filter | undefined) => {
    if (f === undefined) return;
    if (typeof f === 'string') {
      const c = parseCondition(f);
      if (!c) return;
      if (c.op === 'inFolder' && c.value) out.folder ??= c.value;
      else if (c.op === 'hasTag' && c.value) out.tags.push(c.value.replace(/^#/, ''));
      else if (c.op === '==' && c.prop === 'file.folder') out.folder ??= c.value;
      else if (c.op === '==' && c.prop.startsWith('note.')) {
        const name = c.prop.slice(5);
        out.props[name] = c.kind === 'number' ? Number(c.value) : c.kind === 'bool' ? c.value === 'true' : c.value;
      }
      return;
    }
    if ('and' in f) f.and.forEach(visit);
  };
  filters.forEach(visit);
  return out;
}
