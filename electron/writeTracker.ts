/** How long closing a window or quitting waits, in total, for one write to a remote vault. */
export const REMOTE_WRITE_WAIT_MS = 2000;

interface Tracked {
  done: Promise<unknown>;
  remote: boolean;
  /** Set when something first waits for a remote write; past it, waits leave the write behind. */
  waitUntil?: number;
}

/**
 * The renderer's file writes still running, per webContents. Closing and quitting wait for them.
 * A remote write can hang until its connection's liveness limit after a network drop, and the
 * renderer journals remote edits before such a wait, so remote writes get at most
 * `REMOTE_WRITE_WAIT_MS`. Local writes are waited for until they finish.
 */
export class WriteTracker {
  private pending = new Map<number, Set<Tracked>>();

  constructor(private remoteWaitMs = REMOTE_WRITE_WAIT_MS) {}

  track<T>(sender: number, write: Promise<T>, remote: boolean): Promise<T> {
    let set = this.pending.get(sender);
    if (!set) this.pending.set(sender, (set = new Set()));
    const entry: Tracked = { done: write, remote };
    set.add(entry);
    const drop = () => {
      set.delete(entry);
      if (!set.size && this.pending.get(sender) === set) this.pending.delete(sender);
    };
    void write.then(drop, drop);
    return write;
  }

  private current(sender?: number): Tracked[] {
    if (sender !== undefined) return [...(this.pending.get(sender) ?? [])];
    return [...this.pending.values()].flatMap((s) => [...s]);
  }

  /** Writes still worth waiting for: every local write and remote writes within their wait. */
  private due(sender: number | undefined, now: number): Tracked[] {
    return this.current(sender).filter((w) => !w.remote || w.waitUntil === undefined || w.waitUntil > now);
  }

  /** True while `settle` would wait for something. */
  waiting(sender?: number): boolean {
    return this.due(sender, Date.now()).length > 0;
  }

  /** Waits for the writes of `sender`, or of every sender, including writes started meanwhile. */
  async settle(sender?: number): Promise<void> {
    for (;;) {
      const now = Date.now();
      const writes = this.due(sender, now);
      if (!writes.length) return;
      let soonest = Infinity;
      for (const w of writes) if (w.remote) soonest = Math.min(soonest, (w.waitUntil ??= now + this.remoteWaitMs) - now);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const all = Promise.allSettled(writes.map((w) => w.done));
      await (soonest === Infinity ? all : Promise.race([all, new Promise<void>((r) => (timer = setTimeout(r, soonest)))]));
      clearTimeout(timer);
    }
  }
}
