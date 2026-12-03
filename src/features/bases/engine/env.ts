import type { BaseDataSource } from './source';
import { EvalError, type FileValue, type Value } from './values';

export type Fn = (e: Env) => Value;

export interface CompiledExpr {
  src: string;
  fn: Fn;
  /** Syntax error; `fn` then returns null. */
  error?: string;
}

/** Per-evaluation state shared by every row: formulas, `this`, the clock. */
export class Scope {
  formulas = new Map<string, CompiledExpr>();
  thisValue: Value = null;
  thisPath: string | null = null;
  now: Date;
  errors = new Set<string>();
  constructor(readonly source: BaseDataSource, now?: Date) {
    this.now = now ?? new Date();
  }
  report(message: string): void {
    if (this.errors.size < 20) this.errors.add(message);
  }
}

/** Per-row evaluation state. */
export class Env {
  locals: Record<string, Value> | null = null;
  formulaCache = new Map<string, Value>();
  private evaluating = new Set<string>();
  constructor(public row: FileValue, readonly scope: Scope) {}

  formula(name: string): Value {
    const cache = this.formulaCache;
    const hit = cache.get(name);
    if (hit !== undefined) return hit;
    const compiled = this.scope.formulas.get(name);
    if (!compiled) return null;
    if (this.evaluating.has(name)) throw new EvalError(`Circular reference in formula "${name}"`);
    this.evaluating.add(name);
    let v: Value = null;
    try {
      v = compiled.fn(this);
    } catch (e) {
      if (e instanceof EvalError && e.message.startsWith('Circular')) {
        this.scope.report(e.message);
      } else this.scope.report(`formula.${name}: ${(e as Error).message}`);
      v = null;
    } finally {
      this.evaluating.delete(name);
    }
    cache.set(name, v);
    return v;
  }

  /** Runs `fn` with extra local names (`value`, `index`, `acc`, `values`) bound. */
  withLocals<T>(locals: Record<string, Value>, fn: () => T): T {
    const saved = this.locals;
    this.locals = saved ? { ...saved, ...locals } : locals;
    try {
      return fn();
    } finally {
      this.locals = saved;
    }
  }
}

export class NoteScope {}
export class FormulaScope {}
export const NOTE_SCOPE = new NoteScope();
export const FORMULA_SCOPE = new FormulaScope();
