/** Parser for the search query language in docs/VAULT_FORMAT_REFERENCE.md section 5. */

export type Operator =
  | 'file' | 'path' | 'content' | 'tag' | 'line' | 'block' | 'section' | 'task' | 'task-todo' | 'task-done'
  | 'match-case' | 'ignore-case' | 'match-accents' | 'ignore-accents';

export type PropValue =
  | { kind: 'null' }
  | { kind: 'cmp'; op: '<' | '>' | '<=' | '>=' | '='; num: number }
  | { kind: 'query'; query: QueryNode };

export type QueryNode =
  | { type: 'and'; children: QueryNode[] }
  | { type: 'or'; children: QueryNode[] }
  | { type: 'not'; child: QueryNode }
  /** A word or "quoted phrase"; both match as substrings. Words ignore accents; phrases match them exactly. */
  | { type: 'term'; value: string; phrase: boolean }
  | { type: 'regex'; source: string }
  | { type: 'op'; op: Operator; child: QueryNode }
  /** `[name]`, `[name:null]`, `[name:>5]` or `[name:value query]`. */
  | { type: 'prop'; name: string; value: PropValue | null }
  /**
   * `linktype:supports`, `linktype:*` or `linktype:supports:[[Target]]`: notes with an outgoing link of that type.
   * `backlinktype:` matches the targets of such links instead. `linkType` is lowercased; `target` is as written.
   */
  | { type: 'linktype'; back: boolean; linkType: string; target: string | null };

export class QuerySyntaxError extends Error {
  constructor(message: string, readonly offset: number) {
    super(message);
  }
}

const OPERATORS = new Set<Operator>([
  'file', 'path', 'content', 'tag', 'line', 'block', 'section', 'task', 'task-todo', 'task-done', 'match-case', 'ignore-case',
  'match-accents', 'ignore-accents',
]);
const RE_OPERATOR = /([a-z-]+):/y;
const RE_CMP = /^(<=|>=|<|>|=)\s*(-?\d+(?:\.\d+)?)$/;

function isWs(c: string | undefined): boolean {
  return c === ' ' || c === '\t' || c === '\n' || c === '\r';
}

class Parser {
  i = 0;

  constructor(private s: string) {}

  parse(): QueryNode | null {
    this.ws();
    if (this.i >= this.s.length) return null;
    const node = this.or();
    this.ws();
    if (this.i < this.s.length) throw new QuerySyntaxError(this.s[this.i] === ')' ? 'Unexpected ")"' : 'Unexpected input', this.i);
    return node;
  }

  private ws(): void {
    while (isWs(this.s[this.i])) this.i++;
  }

  private atOr(): boolean {
    const s = this.s;
    return s.startsWith('OR', this.i) && (this.i + 2 >= s.length || isWs(s[this.i + 2]) || s[this.i + 2] === '(');
  }

  private or(): QueryNode {
    const parts = [this.and()];
    for (;;) {
      this.ws();
      if (!this.atOr()) break;
      const at = this.i;
      this.i += 2;
      this.ws();
      if (this.i >= this.s.length || this.s[this.i] === ')' || this.atOr()) throw new QuerySyntaxError('Expected a term after OR', at);
      parts.push(this.and());
    }
    return parts.length === 1 ? parts[0] : { type: 'or', children: parts };
  }

  private and(): QueryNode {
    const items: QueryNode[] = [];
    for (;;) {
      this.ws();
      if (this.i >= this.s.length || this.s[this.i] === ')' || this.atOr()) break;
      items.push(this.unary());
    }
    if (!items.length) {
      throw new QuerySyntaxError(this.atOr() ? 'OR needs a term on both sides' : this.s[this.i] === ')' ? 'Empty group' : 'Expected a term', this.i);
    }
    return items.length === 1 ? items[0] : { type: 'and', children: items };
  }

  private unary(): QueryNode {
    const s = this.s;
    if (s[this.i] === '-' && this.i + 1 < s.length && !isWs(s[this.i + 1])) {
      this.i++;
      return { type: 'not', child: this.unary() };
    }
    return this.primary();
  }

  private primary(): QueryNode {
    const s = this.s;
    const c = s[this.i];
    const start = this.i;
    if (c === '(') {
      this.i++;
      this.ws();
      if (s[this.i] === ')') throw new QuerySyntaxError('Empty group', this.i);
      const node = this.or();
      this.ws();
      if (s[this.i] !== ')') throw new QuerySyntaxError('Missing closing parenthesis', start);
      this.i++;
      return node;
    }
    if (c === '"') return this.phrase();
    if (c === '/') {
      const re = this.regex();
      if (re) return re;
    }
    if (c === '[') return this.property();
    RE_OPERATOR.lastIndex = this.i;
    const lt = RE_OPERATOR.exec(s);
    if (lt && (lt[1] === 'linktype' || lt[1] === 'backlinktype')) {
      this.i = RE_OPERATOR.lastIndex;
      return this.linkType(lt[1] === 'backlinktype', start);
    }
    RE_OPERATOR.lastIndex = this.i;
    const m = RE_OPERATOR.exec(s);
    if (m && OPERATORS.has(m[1] as Operator)) {
      this.i = RE_OPERATOR.lastIndex;
      if (this.i >= s.length || isWs(s[this.i]) || s[this.i] === ')') throw new QuerySyntaxError(`"${m[1]}:" needs a value`, start);
      return { type: 'op', op: m[1] as Operator, child: this.unary() };
    }
    let j = this.i;
    while (j < s.length && !isWs(s[j]) && s[j] !== '(' && s[j] !== ')') j++;
    if (j === this.i) throw new QuerySyntaxError(`Unexpected "${c}"`, this.i);
    const value = s.slice(this.i, j);
    this.i = j;
    return { type: 'term', value, phrase: false };
  }

  private phrase(): QueryNode {
    const s = this.s;
    const start = this.i;
    let out = '';
    for (let j = this.i + 1; j < s.length; j++) {
      const ch = s[j];
      if (ch === '\\' && (s[j + 1] === '"' || s[j + 1] === '\\')) {
        out += s[++j];
      } else if (ch === '"') {
        this.i = j + 1;
        return { type: 'term', value: out, phrase: true };
      } else out += ch;
    }
    throw new QuerySyntaxError('Unclosed quote', start);
  }

  /** The value of `linktype:`: a type (quoted when it has spaces) or "*", then an optional ":" and target. */
  private linkType(back: boolean, start: number): QueryNode {
    const s = this.s;
    const op = back ? 'backlinktype' : 'linktype';
    let linkType: string;
    if (s[this.i] === '"') {
      const t = this.phrase();
      linkType = t.type === 'term' ? t.value : '';
    } else {
      let j = this.i;
      while (j < s.length && !isWs(s[j]) && s[j] !== ':' && s[j] !== '(' && s[j] !== ')') j++;
      linkType = s.slice(this.i, j);
      this.i = j;
    }
    linkType = linkType.trim().toLowerCase().replace(/\s+/g, ' ');
    if (!linkType) throw new QuerySyntaxError(`"${op}:" needs a link type`, start);
    let target: string | null = null;
    if (s[this.i] === ':') {
      this.i++;
      if (s.startsWith('[[', this.i)) {
        const end = s.indexOf(']]', this.i + 2);
        if (end < 0) throw new QuerySyntaxError('Missing "]]"', this.i);
        target = s.slice(this.i + 2, end);
        this.i = end + 2;
      } else if (s[this.i] === '"') {
        const t = this.phrase();
        target = t.type === 'term' ? t.value : '';
      } else {
        let j = this.i;
        while (j < s.length && !isWs(s[j]) && s[j] !== '(' && s[j] !== ')') j++;
        target = s.slice(this.i, j);
        this.i = j;
      }
      target = target.split('|')[0].split('#')[0].trim();
      if (!target) throw new QuerySyntaxError(`"${op}:${linkType}:" needs a target`, start);
    }
    return { type: 'linktype', back, linkType, target };
  }

  /** `/regex/`. Null when there is no closing slash, so "/path" reads as a word. */
  private regex(): QueryNode | null {
    const s = this.s;
    let j = this.i + 1;
    for (; j < s.length; j++) {
      if (s[j] === '\\') j++;
      else if (s[j] === '/') break;
    }
    if (j >= s.length || j === this.i + 1) return null;
    const source = s.slice(this.i + 1, j);
    try {
      new RegExp(source);
    } catch (err) {
      throw new QuerySyntaxError(`Invalid regular expression: ${(err as Error).message}`, this.i);
    }
    this.i = j + 1;
    return { type: 'regex', source };
  }

  private property(): QueryNode {
    const s = this.s;
    const start = this.i;
    let j = this.i + 1;
    let quote = false;
    let depth = 0;
    for (; j < s.length; j++) {
      const ch = s[j];
      if (ch === '\\') j++;
      else if (ch === '"') quote = !quote;
      else if (!quote && ch === '[') depth++;
      else if (!quote && ch === ']' && depth-- === 0) break;
    }
    if (j >= s.length) throw new QuerySyntaxError('Missing "]"', start);
    const inner = s.slice(this.i + 1, j);
    this.i = j + 1;
    const colon = inner.indexOf(':');
    const name = (colon < 0 ? inner : inner.slice(0, colon)).trim().replace(/^"(.*)"$/, '$1');
    if (!name) throw new QuerySyntaxError('Property name is missing', start);
    if (colon < 0) return { type: 'prop', name, value: null };
    const raw = inner.slice(colon + 1).trim();
    if (!raw) throw new QuerySyntaxError(`Property "${name}" needs a value after ":"`, start);
    if (raw === 'null') return { type: 'prop', name, value: { kind: 'null' } };
    const unquoted = raw.length > 1 && raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1) : raw;
    const cmp = RE_CMP.exec(unquoted);
    if (cmp) return { type: 'prop', name, value: { kind: 'cmp', op: cmp[1] as '<', num: Number(cmp[2]) } };
    let query: QueryNode | null;
    try {
      query = new Parser(raw).parse();
    } catch (err) {
      if (err instanceof QuerySyntaxError) throw new QuerySyntaxError(err.message, start + 1 + colon + 1 + err.offset);
      throw err;
    }
    return { type: 'prop', name, value: query ? { kind: 'query', query } : null };
  }
}

/** Parses a query. Null for an empty query; throws `QuerySyntaxError` on bad syntax. */
export function parseQuery(query: string): QueryNode | null {
  return new Parser(query).parse();
}

/** A description of the first syntax error, or null when the query parses. */
export function validateQuery(query: string): string | null {
  try {
    parseQuery(query);
    return null;
  } catch (err) {
    if (err instanceof QuerySyntaxError) return err.message;
    throw err;
  }
}

/** True when the node contains a negation anywhere, which makes whole-file prefilters unsafe. */
export function hasNegation(node: QueryNode): boolean {
  switch (node.type) {
    case 'not':
      return true;
    case 'and':
    case 'or':
      return node.children.some(hasNegation);
    case 'op':
      return hasNegation(node.child);
    default:
      return false;
  }
}
