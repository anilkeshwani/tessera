import { scanText, type Guards, type Needle, type Scan } from '@/core/replace/pattern';

/**
 * Regular expressions can backtrack for seconds on a crafted note (`/x|(a+)+$/` on a long run of
 * "a"), and a running `RegExp` cannot be interrupted. Replace therefore scans regex needles in a
 * worker with a time budget per note: when a note runs over, the worker is terminated, the note is
 * reported as too slow and a fresh worker takes the remaining notes. Cancel terminates it at once.
 * Words and phrases are matched with `indexOf` in linear time and are scanned on the main thread.
 */

export type ScanOutcome = Scan | 'timeout' | 'cancelled' | 'unavailable';
export const REGEX_UNAVAILABLE = 'Regular expression replace is unavailable because its worker could not start. Try reopening replace. Words and phrases still work.';

export interface WorkerLike {
  postMessage(message: unknown): void;
  terminate(): void;
  onmessage: ((e: { data: unknown }) => void) | null;
  onerror: ((e: unknown) => void) | null;
}

export interface ScannerOptions {
  /** Longest a single note may take, in ms. */
  budgetMs?: number;
  /** Extra time for a new worker to load before its first note. */
  startupMs?: number;
  /** Creates a worker; null reports a failed start. */
  spawn?: () => WorkerLike | null;
}

export const NOTE_BUDGET_MS = 1000;

interface Pending {
  texts: string[];
  needle: Needle;
  guards: Guards;
  out: ScanOutcome[];
  next: number;
  id: number;
  resolve: (r: ScanOutcome[]) => void;
}

function spawnWorker(): WorkerLike | null {
  if (typeof Worker === 'undefined') return null;
  try {
    return new Worker(new URL('./regexScan.worker.ts', import.meta.url), { type: 'module', name: 'replace-scan' }) as unknown as WorkerLike;
  } catch {
    return null;
  }
}

export class RegexScanner {
  private queue: Pending[] = [];
  private current: Pending | null = null;
  private worker: WorkerLike | null = null;
  private ready = false;
  private broken = false;
  private disposed = false;
  private failures = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private seq = 0;
  private budget: number;
  private startup: number;
  private spawn: () => WorkerLike | null;
  /** Workers terminated because a note ran over its budget. */
  killed = 0;

  constructor(o: ScannerOptions = {}) {
    this.budget = Math.min(NOTE_BUDGET_MS, Math.max(1, Number.isFinite(o.budgetMs) ? o.budgetMs! : NOTE_BUDGET_MS));
    this.startup = o.startupMs ?? 5000;
    this.spawn = o.spawn ?? spawnWorker;
  }

  /** Scans `texts` in order; a worker failure resolves as 'unavailable'. */
  scan(texts: string[], needle: Needle, guards: Guards): Promise<ScanOutcome[]> {
    if (this.disposed) return Promise.resolve(texts.map(() => 'cancelled'));
    if (!texts.length) return Promise.resolve([]);
    if (needle.kind === 'term') return Promise.resolve(texts.map((t) => scanText(t, needle, guards)));
    return new Promise((resolve) => {
      this.queue.push({ texts, needle, guards, out: new Array(texts.length), next: 0, id: 0, resolve });
      this.pump();
    });
  }

  /** Stops every scan in progress or queued; their remaining notes come back as 'cancelled'. */
  cancel(): void {
    const all = [...(this.current ? [this.current] : []), ...this.queue];
    this.queue = [];
    if (this.current) this.kill();
    this.current = null;
    for (const p of all) {
      for (let k = p.next; k < p.texts.length; k++) p.out[k] = 'cancelled';
      p.resolve(p.out);
    }
  }

  dispose(): void {
    this.disposed = true;
    this.cancel();
    this.kill();
  }

  private pump(): void {
    if (this.current || !this.queue.length) return;
    this.current = this.queue.shift()!;
    this.send(this.current);
  }

  private send(p: Pending): void {
    if (p.next >= p.texts.length) return this.finish(p);
    const w = this.ensureWorker();
    if (!w) {
      for (; p.next < p.texts.length; p.next++) p.out[p.next] = 'unavailable';
      return this.finish(p);
    }
    p.id = ++this.seq;
    try {
      w.postMessage({ id: p.id, texts: p.texts.slice(p.next), needle: p.needle, guards: p.guards });
      this.arm();
    } catch {
      this.failedWorker(w);
    }
  }

  private ensureWorker(): WorkerLike | null {
    if (this.worker || this.broken) return this.worker;
    let w: WorkerLike | null = null;
    try { w = this.spawn(); } catch { /* Worker creation may be blocked by the host. */ }
    if (!w) {
      if (++this.failures >= 2) this.broken = true;
      return this.broken ? null : this.ensureWorker();
    }
    this.ready = false;
    w.onmessage = (e) => this.onMessage(w, e.data as { ready?: boolean; id?: number; scan?: Scan });
    w.onerror = (e) => {
      console.error('replace scan worker failed', e);
      this.failedWorker(w);
    };
    this.worker = w;
    return w;
  }

  private failedWorker(w: WorkerLike): void {
    if (this.worker !== w) return;
    this.kill();
    if (++this.failures >= 2) this.broken = true;
    if (this.current) this.send(this.current);
  }

  private arm(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.onTimeout(), this.ready ? this.budget : this.budget + this.startup);
  }

  private onMessage(w: WorkerLike, data: { ready?: boolean; id?: number; scan?: Scan }): void {
    if (w !== this.worker) return;
    if (data.ready) {
      this.ready = true;
      if (this.current) this.arm();
      return;
    }
    const p = this.current;
    if (!p || data.id !== p.id || !data.scan) return;
    p.out[p.next++] = data.scan;
    if (p.next >= p.texts.length) this.finish(p);
    else this.arm();
  }

  private onTimeout(): void {
    const p = this.current;
    if (!p) return;
    if (!this.ready && this.worker) return this.failedWorker(this.worker);
    p.out[p.next++] = 'timeout';
    this.kill();
    this.killed++;
    this.send(p);
  }

  private finish(p: Pending): void {
    clearTimeout(this.timer);
    if (this.current === p) this.current = null;
    p.resolve(p.out);
    this.pump();
  }

  private kill(): void {
    clearTimeout(this.timer);
    this.worker?.terminate();
    this.worker = null;
    this.ready = false;
  }
}
