/** Lexer and parser for the filter and formula language. Produces a plain AST; see compile.ts. */
export type Node =
  | { t: 'num'; v: number }
  | { t: 'str'; v: string }
  | { t: 'bool'; v: boolean }
  | { t: 'null' }
  | { t: 'regex'; src: string; flags: string }
  | { t: 'id'; name: string }
  | { t: 'member'; obj: Node; name: string }
  | { t: 'index'; obj: Node; idx: Node }
  | { t: 'call'; callee: Node; args: Node[] }
  | { t: 'unary'; op: '!' | '-'; arg: Node }
  | { t: 'bin'; op: string; l: Node; r: Node }
  | { t: 'list'; items: Node[] }
  | { t: 'obj'; entries: [string, Node][] };

export class ParseError extends Error {
  constructor(message: string, readonly pos: number) {
    super(`${message} (at ${pos})`);
  }
}

type Tok =
  | { k: 'num'; v: number; pos: number }
  | { k: 'str'; v: string; pos: number }
  | { k: 'regex'; src: string; flags: string; pos: number }
  | { k: 'id'; v: string; pos: number }
  | { k: 'op'; v: string; pos: number }
  | { k: 'eof'; pos: number };

const OPS3 = ['==='];
const OPS2 = ['==', '!=', '>=', '<=', '&&', '||'];
const SINGLE = '+-*/%<>!()[]{},.:?';

const isIdStart = (c: string) => /[\p{L}_$]/u.test(c);
const isIdPart = (c: string) => /[\p{L}\p{N}_$]/u.test(c);

export function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') {
      i++;
      continue;
    }
    const pos = i;
    if (c >= '0' && c <= '9') {
      const m = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(src.slice(i))!;
      // A trailing dot belongs to member access ("1.toFixed"), so only take it when digits follow.
      let text = m[0];
      if (text.endsWith('.')) text = text.slice(0, -1);
      out.push({ k: 'num', v: Number(text), pos });
      i += text.length;
      continue;
    }
    if (c === '"' || c === "'") {
      let s = '';
      i++;
      for (;;) {
        if (i >= src.length) throw new ParseError('Unterminated string', pos);
        const d = src[i++];
        if (d === c) break;
        if (d === '\\') {
          const e = src[i++];
          s += e === 'n' ? '\n' : e === 't' ? '\t' : e === 'r' ? '\r' : e;
        } else s += d;
      }
      out.push({ k: 'str', v: s, pos });
      continue;
    }
    if (isIdStart(c)) {
      let j = i + 1;
      while (j < src.length && isIdPart(src[j])) j++;
      out.push({ k: 'id', v: src.slice(i, j), pos });
      i = j;
      continue;
    }
    if (c === '/') {
      const prev = out[out.length - 1];
      const valueEnd = prev && (prev.k === 'num' || prev.k === 'str' || prev.k === 'id' || prev.k === 'regex' || (prev.k === 'op' && (prev.v === ')' || prev.v === ']' || prev.v === '}')));
      if (!valueEnd) {
        let j = i + 1;
        let inClass = false;
        for (; j < src.length; j++) {
          const d = src[j];
          if (d === '\\') j++;
          else if (d === '[') inClass = true;
          else if (d === ']') inClass = false;
          else if (d === '/' && !inClass) break;
        }
        if (j >= src.length) throw new ParseError('Unterminated regular expression', pos);
        const body = src.slice(i + 1, j);
        let k = j + 1;
        while (k < src.length && /[a-z]/.test(src[k])) k++;
        out.push({ k: 'regex', src: body, flags: src.slice(j + 1, k), pos });
        i = k;
        continue;
      }
    }
    const three = src.slice(i, i + 3);
    if (OPS3.includes(three)) {
      out.push({ k: 'op', v: '==', pos });
      i += 3;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (OPS2.includes(two)) {
      out.push({ k: 'op', v: two, pos });
      i += 2;
      continue;
    }
    if (SINGLE.includes(c)) {
      out.push({ k: 'op', v: c, pos });
      i++;
      continue;
    }
    throw new ParseError(`Unexpected character "${c}"`, pos);
  }
  out.push({ k: 'eof', pos: src.length });
  return out;
}

const BINARY: Record<string, number> = { '||': 1, '&&': 2, '==': 3, '!=': 3, '<': 4, '>': 4, '<=': 4, '>=': 4, '+': 5, '-': 5, '*': 6, '/': 6, '%': 6 };

export function parseExpression(src: string): Node {
  const toks = tokenize(src);
  let p = 0;
  const peek = () => toks[p];
  const isOp = (v: string) => toks[p].k === 'op' && (toks[p] as { v: string }).v === v;
  const expectOp = (v: string) => {
    if (!isOp(v)) throw new ParseError(`Expected "${v}"`, toks[p].pos);
    p++;
  };

  const parseBinary = (minPrec: number): Node => {
    let left = parseUnary();
    for (;;) {
      const t = peek();
      if (t.k !== 'op') break;
      const prec = BINARY[t.v];
      if (prec === undefined || prec < minPrec) break;
      p++;
      const right = parseBinary(prec + 1);
      left = { t: 'bin', op: t.v, l: left, r: right };
    }
    return left;
  };

  const parseUnary = (): Node => {
    if (isOp('!')) {
      p++;
      return { t: 'unary', op: '!', arg: parseUnary() };
    }
    if (isOp('-')) {
      p++;
      return { t: 'unary', op: '-', arg: parseUnary() };
    }
    return parsePostfix();
  };

  const parseArgs = (close: string): Node[] => {
    const args: Node[] = [];
    while (!isOp(close)) {
      args.push(parseBinary(1));
      if (isOp(',')) p++;
      else break;
    }
    expectOp(close);
    return args;
  };

  const parsePostfix = (): Node => {
    let node = parsePrimary();
    for (;;) {
      if (isOp('.')) {
        p++;
        const t = peek();
        if (t.k !== 'id') throw new ParseError('Expected a property name after "."', t.pos);
        p++;
        node = { t: 'member', obj: node, name: t.v };
      } else if (isOp('(')) {
        p++;
        node = { t: 'call', callee: node, args: parseArgs(')') };
      } else if (isOp('[')) {
        p++;
        const idx = parseBinary(1);
        expectOp(']');
        node = { t: 'index', obj: node, idx };
      } else break;
    }
    return node;
  };

  const parsePrimary = (): Node => {
    const t = peek();
    switch (t.k) {
      case 'num': p++; return { t: 'num', v: t.v };
      case 'str': p++; return { t: 'str', v: t.v };
      case 'regex':
        p++;
        try {
          if (t.src.length > 500) throw new Error('Regular expression is too long (500 characters at most)');
          new RegExp(t.src, t.flags);
        } catch (e) {
          throw new ParseError(`Invalid regular expression: ${(e as Error).message}`, t.pos);
        }
        return { t: 'regex', src: t.src, flags: t.flags };
      case 'id':
        p++;
        if (t.v === 'true') return { t: 'bool', v: true };
        if (t.v === 'false') return { t: 'bool', v: false };
        if (t.v === 'null') return { t: 'null' };
        return { t: 'id', name: t.v };
      case 'op':
        if (t.v === '(') {
          p++;
          const e = parseBinary(1);
          expectOp(')');
          return e;
        }
        if (t.v === '[') {
          p++;
          return { t: 'list', items: parseArgs(']') };
        }
        if (t.v === '{') {
          p++;
          const entries: [string, Node][] = [];
          while (!isOp('}')) {
            const k = peek();
            if (k.k !== 'str' && k.k !== 'id' && k.k !== 'num') throw new ParseError('Expected an object key', k.pos);
            p++;
            expectOp(':');
            entries.push([String(k.k === 'id' || k.k === 'str' ? k.v : k.v), parseBinary(1)]);
            if (isOp(',')) p++;
            else break;
          }
          expectOp('}');
          return { t: 'obj', entries };
        }
        throw new ParseError(`Unexpected "${t.v}"`, t.pos);
      default:
        throw new ParseError('Unexpected end of expression', t.pos);
    }
  };

  const node = parseBinary(1);
  if (peek().k !== 'eof') throw new ParseError('Unexpected input', peek().pos);
  return node;
}
