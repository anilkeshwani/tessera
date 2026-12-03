/** Minimal typed event emitter. `on` returns an unsubscribe function. */
export class Emitter<T extends Record<string, unknown[]>> {
  private handlers = new Map<keyof T, Set<(...a: any[]) => void>>();

  on<K extends keyof T>(name: K, fn: (...args: T[K]) => void): () => void {
    let set = this.handlers.get(name);
    if (!set) this.handlers.set(name, (set = new Set()));
    set.add(fn);
    return () => set!.delete(fn);
  }

  emit<K extends keyof T>(name: K, ...args: T[K]): void {
    const set = this.handlers.get(name);
    if (!set) return;
    for (const fn of [...set]) {
      try {
        fn(...args);
      } catch (err) {
        console.error(`handler for "${String(name)}" threw`, err);
      }
    }
  }
}
