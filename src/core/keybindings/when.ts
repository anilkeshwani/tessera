/**
 * `when` clauses: VS Code's context-key expression subset. Grammar, loosest first:
 *   or  := and ("||" and)*
 *   and := not ("&&" not)*
 *   not := "!" not | cmp
 *   cmp := atom (("==" | "!=") value)?
 *   atom := identifier | "true" | "false" | "(" or ")"
 */

export type WhenExpr =
  | { t: 'const'; v: boolean }
  | { t: 'key'; k: string }
  | { t: 'eq'; k: string; v: string; neg: boolean }
  | { t: 'not'; e: WhenExpr }
  | { t: 'and'; a: WhenExpr; b: WhenExpr }
  | { t: 'or'; a: WhenExpr; b: WhenExpr };

export type ContextGetter = (key: string) => unknown;

type Tok = { k: 'id' | 'str' | 'op'; v: string; at: number };

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (two === '&&' || two === '||' || two === '==' || two === '!=') {
      out.push({ k: 'op', v: two, at: i });
      i += 2;
      continue;
    }
    if (ch === '!' || ch === '(' || ch === ')') {
      out.push({ k: 'op', v: ch, at: i });
      i++;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const end = src.indexOf(ch, i + 1);
      if (end < 0) throw new Error(`unterminated string at column ${i + 1}`);
      out.push({ k: 'str', v: src.slice(i + 1, end), at: i });
      i = end + 1;
      continue;
    }
    const m = /^[A-Za-z0-9_.:\-/]+/.exec(src.slice(i));
    if (!m) throw new Error(`unexpected "${ch}" at column ${i + 1}`);
    out.push({ k: 'id', v: m[0], at: i });
    i += m[0].length;
  }
  return out;
}

/** Parses a `when` expression. Throws an Error with a readable message on bad input. */
export function parseWhen(src: string): WhenExpr {
  const toks = tokenize(src);
  let p = 0;
  const peek = () => toks[p];
  const isOp = (v: string) => peek()?.k === 'op' && peek()!.v === v;
  const fail = (what: string): never => {
    const t = peek();
    throw new Error(t ? `${what} at column ${t.at + 1}` : `${what} at the end`);
  };
  const or = (): WhenExpr => {
    let a = and();
    while (isOp('||')) {
      p++;
      a = { t: 'or', a, b: and() };
    }
    return a;
  };
  const and = (): WhenExpr => {
    let a = not();
    while (isOp('&&')) {
      p++;
      a = { t: 'and', a, b: not() };
    }
    return a;
  };
  const not = (): WhenExpr => {
    if (isOp('!')) {
      p++;
      return { t: 'not', e: not() };
    }
    return cmp();
  };
  const cmp = (): WhenExpr => {
    const t = peek();
    if (!t) return fail('expected a context key');
    if (t.k === 'op' && t.v === '(') {
      p++;
      const e = or();
      if (!isOp(')')) fail('expected ")"');
      p++;
      return e;
    }
    if (t.k !== 'id') return fail(`unexpected "${t.v}"`);
    p++;
    if (t.v === 'true' || t.v === 'false') return { t: 'const', v: t.v === 'true' };
    if (isOp('==') || isOp('!=')) {
      const neg = peek()!.v === '!=';
      p++;
      const v = peek();
      if (!v || v.k === 'op') return fail('expected a value');
      p++;
      return { t: 'eq', k: t.v, v: v.v, neg };
    }
    return { t: 'key', k: t.v };
  };
  if (!toks.length) throw new Error('empty expression');
  const e = or();
  if (p < toks.length) fail(`unexpected "${peek()!.v}"`);
  return e;
}

export function evaluateWhen(e: WhenExpr, get: ContextGetter): boolean {
  switch (e.t) {
    case 'const':
      return e.v;
    case 'key':
      return !!get(e.k);
    case 'eq': {
      const v = get(e.k);
      const same = v !== undefined && v !== null && String(v) === e.v;
      return e.neg ? !same : same;
    }
    case 'not':
      return !evaluateWhen(e.e, get);
    case 'and':
      return evaluateWhen(e.a, get) && evaluateWhen(e.b, get);
    case 'or':
      return evaluateWhen(e.a, get) || evaluateWhen(e.b, get);
  }
}

export function whenKeys(e: WhenExpr, out = new Set<string>()): Set<string> {
  if (e.t === 'key' || e.t === 'eq') out.add(e.k);
  else if (e.t === 'not') whenKeys(e.e, out);
  else if (e.t === 'and' || e.t === 'or') {
    whenKeys(e.a, out);
    whenKeys(e.b, out);
  }
  return out;
}
