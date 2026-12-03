import { Env, FORMULA_SCOPE, NOTE_SCOPE, FormulaScope, NoteScope, type CompiledExpr, type Fn } from './env';
import { GLOBALS, callMethod, getField, lookupFile } from './functions';
import { parseExpression, type Node } from './parser';
import {
  Duration,
  EvalError,
  FileValue,
  LinkValue,
  addDuration,
  asDate,
  equals,
  orderOf,
  parseDateString,
  parseDuration,
  toStr,
  truthy,
  typeOf,
  type Value,
} from './values';

const LOCAL_NAMES = new Set(['value', 'index', 'acc', 'values']);

function member(obj: Value, name: string, env: Env): Value {
  if (obj instanceof NoteScope) return env.row.note(name);
  if (obj instanceof FormulaScope) return env.formula(name);
  return getField(obj, name, env);
}

function indexInto(obj: Value, idx: Value, env: Env): Value {
  if (obj === null || obj === undefined || idx === null) return null;
  if (obj instanceof NoteScope || obj instanceof FormulaScope) return typeof idx === 'string' ? member(obj, idx, env) : null;
  if (Array.isArray(obj)) {
    if (typeof idx !== 'number') return null;
    return obj[idx < 0 ? obj.length + idx : idx] ?? null;
  }
  if (typeof obj === 'string') {
    if (typeof idx !== 'number') return null;
    return obj[idx < 0 ? obj.length + idx : idx] ?? null;
  }
  if (typeof idx === 'string') return getField(obj, idx, env);
  return null;
}

function arith(op: string, a: Value, b: Value): Value {
  if (op === '+') {
    if (typeof a === 'string' || typeof b === 'string') {
      // `date + "1 day"` is date arithmetic; so is "2024-01-01" + "1 day" when both sides parse.
      if (typeof b === 'string' && (a instanceof Date || typeof a === 'string')) {
        const d = a instanceof Date ? a : parseDateString(a as string);
        const dur = d && parseDuration(b);
        if (d && dur) return addDuration(d, dur);
      }
      return toStr(a) + toStr(b);
    }
    if (a === null || b === null) return null;
    if (typeof a === 'number' && typeof b === 'number') return a + b;
    if (a instanceof Date) {
      const dur = b instanceof Duration ? b : null;
      if (dur) return addDuration(a, dur);
    }
    if (a instanceof Duration && b instanceof Duration) return new Duration(a.ms + b.ms, a.months + b.months);
    if (Array.isArray(a) && Array.isArray(b)) return [...a, ...b];
    throw new EvalError(`Cannot add ${typeOf(a)} and ${typeOf(b)}`);
  }
  if (a === null || b === null) return null;
  const strDur = (x: Value) => (typeof x === 'string' ? parseDuration(x) : x instanceof Duration ? x : null);
  switch (op) {
    case '-': {
      if (typeof a === 'number' && typeof b === 'number') return a - b;
      const da = asDate(a);
      if (da) {
        if (b instanceof Date) return new Duration(da.getTime() - b.getTime());
        const dur = strDur(b);
        if (dur) return addDuration(da, dur, -1);
        const db = asDate(b);
        if (db) return new Duration(da.getTime() - db.getTime());
      }
      if (a instanceof Duration && b instanceof Duration) return new Duration(a.ms - b.ms, a.months - b.months);
      throw new EvalError(`Cannot subtract ${typeOf(b)} from ${typeOf(a)}`);
    }
    case '*':
      if (typeof a === 'number' && typeof b === 'number') return a * b;
      if (a instanceof Duration && typeof b === 'number') return new Duration(a.ms * b, a.months * b);
      throw new EvalError(`Cannot multiply ${typeOf(a)} by ${typeOf(b)}`);
    case '/':
      if (typeof a === 'number' && typeof b === 'number') return a / b;
      if (a instanceof Duration && typeof b === 'number') return new Duration(a.ms / b, a.months / b);
      throw new EvalError(`Cannot divide ${typeOf(a)} by ${typeOf(b)}`);
    case '%':
      if (typeof a === 'number' && typeof b === 'number') return a % b;
      throw new EvalError(`Cannot take ${typeOf(a)} modulo ${typeOf(b)}`);
  }
  throw new EvalError(`Unknown operator ${op}`);
}

function propertyGetter(name: string): Fn {
  if (LOCAL_NAMES.has(name)) return (e) => (e.locals && name in e.locals ? e.locals[name] : e.row.note(name));
  return (e) => e.row.note(name);
}

function compileNode(n: Node): Fn {
  switch (n.t) {
    case 'num': case 'str': case 'bool': {
      const v = n.v;
      return () => v;
    }
    case 'null': return () => null;
    case 'regex': {
      if (n.src.length > 500) throw new Error('Regular expression is too long (500 characters at most)');
      const re = new RegExp(n.src, n.flags);
      return () => re;
    }
    case 'id': {
      switch (n.name) {
        case 'file': return (e) => e.row;
        case 'note': return () => NOTE_SCOPE as unknown as Value;
        case 'formula': return () => FORMULA_SCOPE as unknown as Value;
        case 'this': return (e) => e.scope.thisValue;
        default: return propertyGetter(n.name);
      }
    }
    case 'member': {
      const name = n.name;
      if (n.obj.t === 'id') {
        const id = n.obj.name;
        if (id === 'file') return (e) => e.row.fileProp(name);
        if (id === 'note') return (e) => e.row.note(name);
        if (id === 'formula') return (e) => e.formula(name);
      }
      const obj = compileNode(n.obj);
      return (e) => member(obj(e), name, e);
    }
    case 'index': {
      const obj = compileNode(n.obj);
      const idx = compileNode(n.idx);
      return (e) => indexInto(obj(e), idx(e), e);
    }
    case 'call': {
      const args = n.args.map(compileNode);
      if (n.callee.t === 'id') {
        const g = GLOBALS[n.callee.name];
        if (!g) throw new EvalError(`Unknown function "${n.callee.name}"`);
        if (g.lazy) {
          const f = g.f;
          return (e) => f(args, e);
        }
        const f = g.f;
        return (e) => f(args.map((a) => a(e)), e);
      }
      if (n.callee.t === 'member') {
        const name = n.callee.name;
        const objNode = n.callee.obj;
        // `file.hasTag(...)` and similar skip building the receiver generically.
        const obj = compileNode(objNode);
        return (e) => callMethod(obj(e), name, args, e);
      }
      throw new EvalError('Only named functions and methods can be called');
    }
    case 'unary': {
      const a = compileNode(n.arg);
      if (n.op === '!') return (e) => !truthy(a(e));
      return (e) => {
        const v = a(e);
        if (v === null) return null;
        if (typeof v === 'number') return -v;
        if (v instanceof Duration) return new Duration(-v.ms, -v.months);
        throw new EvalError('Cannot negate value');
      };
    }
    case 'list': {
      const items = n.items.map(compileNode);
      return (e) => items.map((i) => i(e));
    }
    case 'obj': {
      const entries = n.entries.map(([k, v]) => [k, compileNode(v)] as const);
      return (e) => {
        const o: Record<string, Value> = {};
        for (const [k, f] of entries) o[k] = f(e);
        return o;
      };
    }
    case 'bin': {
      const l = compileNode(n.l);
      const r = compileNode(n.r);
      switch (n.op) {
        case '&&': return (e) => { const a = l(e); return truthy(a) ? r(e) : a; };
        case '||': return (e) => { const a = l(e); return truthy(a) ? a : r(e); };
        case '==': return (e) => equals(l(e), r(e));
        case '!=': return (e) => !equals(l(e), r(e));
        case '<': return (e) => { const c = orderOf(l(e), r(e)); return c !== undefined && c < 0; };
        case '>': return (e) => { const c = orderOf(l(e), r(e)); return c !== undefined && c > 0; };
        case '<=': return (e) => { const c = orderOf(l(e), r(e)); return c !== undefined && c <= 0; };
        case '>=': return (e) => { const c = orderOf(l(e), r(e)); return c !== undefined && c >= 0; };
        default: {
          const op = n.op;
          if (op === '+') return (e) => arith('+', l(e), r(e));
          return (e) => arith(op, l(e), r(e));
        }
      }
    }
  }
}

const CACHE_LIMIT = 500;
const cache = new Map<string, CompiledExpr>();

/** Parses and compiles once; later calls with the same text reuse the closure. Syntax errors are returned, not thrown. */
export function compileExpression(src: string): CompiledExpr {
  const hit = cache.get(src);
  if (hit) return hit;
  let out: CompiledExpr;
  try {
    out = { src, fn: compileNode(parseExpression(src)) };
  } catch (e) {
    out = { src, fn: () => null, error: (e as Error).message };
  }
  if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value as string);
  cache.set(src, out);
  return out;
}

/** Evaluates a compiled expression. Runtime errors yield null. */
export function runExpression(c: CompiledExpr, env: Env): Value {
  try {
    return c.fn(env);
  } catch (e) {
    env.scope.report(`${c.src}: ${(e as Error).message}`);
    return null;
  }
}

export { lookupFile, FileValue, LinkValue };
