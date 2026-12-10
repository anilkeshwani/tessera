import { batch, createSignal, type Accessor } from 'solid-js';
import type { App } from '@/core/app';
import { packedCache } from '@/core/metadata';
import { decodeTasks, type PackedCache } from '@/core/metadata/packed';
import { isMarkdown } from '@/core/path';
import { yieldTask } from '@/core/yieldTask';
import { taskFromText, type Task } from './model/task';
import { isClosed } from './model/status';

/** Longest stretch of index work before letting input and rendering run. */
const SLICE_MS = 8;
/** Coalesces bursts of metadata events into one view update. */
const BUMP_MS = 60;

interface Entry {
  pack: PackedCache | undefined;
  tasks: Task[];
}

/**
 * Every task in the vault, kept in step with the metadata index. It reads the index's packed caches,
 * so building it neither rereads files nor goes through the index's small decoded-view cache. Each
 * metadata change re-reads only that note.
 */
export class TaskIndex {
  private byPath = new Map<string, Entry>();
  private flat: Task[] | null = null;
  private openIds: Set<string> | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private offs: (() => void)[] = [];
  private disposed = false;
  readonly version: Accessor<number>;
  private setVersion: (fn: (v: number) => number) => void;
  readonly ready: Promise<void>;
  /** Counts every change at once, unlike `version`, which is debounced for views. */
  changes = 0;
  /** Milliseconds the first full build took, for diagnostics and the performance record. */
  buildMs = 0;

  constructor(private app: App) {
    [this.version, this.setVersion] = createSignal(0);
    this.offs.push(
      app.metadata.on('changed', (path) => this.update(path)),
      app.metadata.on('deleted', (path) => {
        if (this.byPath.delete(path)) this.bump();
      }),
    );
    this.ready = this.build();
  }

  private async build(): Promise<void> {
    await this.app.metadata.ready.catch(() => {});
    const started = performance.now();
    let slice = started;
    const paths = this.app.metadata.indexedNotes ? [...this.app.metadata.indexedNotes()] : this.app.vault.markdownFiles().map((f) => f.path);
    for (const path of paths) {
      if (this.disposed) return;
      if (!this.byPath.has(path)) this.read(path);
      if (performance.now() - slice > SLICE_MS) {
        await yieldTask();
        slice = performance.now();
      }
    }
    this.buildMs = performance.now() - started;
    this.bump(true);
  }

  private read(path: string): void {
    if (!isMarkdown(path)) return;
    const pack = packedCache(this.app.metadata, path);
    const refs = pack ? decodeTasks(pack) : this.app.metadata.getCache(path)?.tasks ?? [];
    if (!refs.length) {
      this.byPath.delete(path);
      return;
    }
    const lines = new Set(refs.map((r) => r.pos.line));
    const tasks: Task[] = [];
    for (const r of refs) {
      // Template placeholders such as `- [ ] ` would show as blank rows.
      if (!r.text.trim()) continue;
      tasks.push(taskFromText(path, r.pos.line, r.status, r.text, r.parent !== undefined && lines.has(r.parent) ? r.parent : undefined));
    }
    this.byPath.set(path, { pack, tasks });
  }

  private update(path: string): void {
    this.read(path);
    this.bump();
  }

  private bump(now = false): void {
    this.changes++;
    this.flat = null;
    this.openIds = null;
    clearTimeout(this.timer);
    if (now) this.setVersion((v) => v + 1);
    else this.timer = setTimeout(() => this.setVersion((v) => v + 1), BUMP_MS);
  }

  /** All tasks, in no particular order. Read `version()` first to track changes. */
  all(): Task[] {
    if (!this.flat) {
      const out: Task[] = [];
      for (const e of this.byPath.values()) for (const t of e.tasks) out.push(t);
      this.flat = out;
    }
    return this.flat;
  }

  tasksIn(path: string): Task[] {
    return this.byPath.get(path)?.tasks ?? [];
  }

  /** True when the task depends on an id that some open task carries. */
  blocked = (t: Task): boolean => {
    if (!t.dependsOn?.length) return false;
    if (!this.openIds) {
      const ids = new Set<string>();
      for (const e of this.byPath.values()) for (const x of e.tasks) if (x.id && !isClosed(x.status)) ids.add(x.id);
      this.openIds = ids;
    }
    return t.dependsOn.some((id) => this.openIds!.has(id));
  };

  /** Subtask counts of a task: how many direct children it has and how many are closed. */
  children(t: Task): { total: number; closed: number } {
    let total = 0, closed = 0;
    for (const x of this.tasksIn(t.path)) {
      if (x.parent !== t.line) continue;
      total++;
      if (isClosed(x.status)) closed++;
    }
    return { total, closed };
  }

  /**
   * Shows an edit before the file write and reindex land, so a toggle in a list feels instant.
   * The next metadata change for the note replaces the patched tasks with the real ones.
   */
  patch(path: string, edits: { line: number; status: string; text: string }[]): void {
    const e = this.byPath.get(path);
    if (!e) return;
    batch(() => {
      for (const ed of edits) {
        const i = e.tasks.findIndex((t) => t.line === ed.line);
        if (i < 0) continue;
        const old = e.tasks[i];
        e.tasks[i] = taskFromText(path, ed.line, ed.status, ed.text, old.parent);
      }
      this.bump(true);
    });
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.timer);
    this.offs.forEach((o) => o());
  }
}

const indexes = new WeakMap<App, { index: TaskIndex; refs: number }>();

/** The app's task index, created on first use and disposed when the last user releases it. */
export function acquireTaskIndex(app: App): { index: TaskIndex; release: () => void } {
  let slot = indexes.get(app);
  if (!slot) indexes.set(app, (slot = { index: new TaskIndex(app), refs: 0 }));
  slot.refs++;
  let released = false;
  return {
    index: slot.index,
    release: () => {
      if (released) return;
      released = true;
      if (--slot!.refs === 0) {
        slot!.index.dispose();
        indexes.delete(app);
      }
    },
  };
}
