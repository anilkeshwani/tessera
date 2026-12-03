/**
 * Undo stack of immutable snapshots. Snapshots share unchanged node objects, so each entry costs
 * two array copies, not a deep clone.
 */
export class History<T> {
  private past: T[] = [];
  private future: T[] = [];
  private lastKey: string | null = null;
  private lastAt = 0;

  constructor(private limit = 200, private coalesceMs = 1000, private now: () => number = () => Date.now()) {}

  /**
   * Records `before`, the state a change is about to replace. Consecutive records with the same
   * `key` inside the coalescing window merge into one step (typing, nudging with arrow keys).
   */
  record(before: T, key?: string): void {
    const t = this.now();
    this.future = [];
    if (key && key === this.lastKey && t - this.lastAt < this.coalesceMs) {
      this.lastAt = t;
      return;
    }
    this.past.push(before);
    if (this.past.length > this.limit) this.past.shift();
    this.lastKey = key ?? null;
    this.lastAt = t;
  }

  /** Ends coalescing so the next change starts a new step. */
  seal(): void {
    this.lastKey = null;
  }

  undo(current: T): T | undefined {
    const prev = this.past.pop();
    if (prev === undefined) return undefined;
    this.future.push(current);
    this.lastKey = null;
    return prev;
  }

  redo(current: T): T | undefined {
    const next = this.future.pop();
    if (next === undefined) return undefined;
    this.past.push(current);
    this.lastKey = null;
    return next;
  }

  canUndo(): boolean {
    return this.past.length > 0;
  }

  canRedo(): boolean {
    return this.future.length > 0;
  }

  clear(): void {
    this.past = [];
    this.future = [];
    this.lastKey = null;
  }
}
