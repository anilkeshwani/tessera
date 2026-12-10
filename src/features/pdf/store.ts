import { batch, createSignal, type Accessor } from 'solid-js';
import type { App } from '@/core/app';
import { deleteAnnotation, emptySidecar, isSidecarText, mergeSidecars, parseSidecar, serializeSidecar, sidecarPathFor, upsertAnnotation, type PdfAnnotation, type Sidecar } from './sidecar';

const SAVE_DELAY_MS = 400;
const MAX_UNDO = 200;

type Snapshot = Map<string, PdfAnnotation>;
const snap = (s: Sidecar): Snapshot => new Map(s.annotations.map((a) => [a.id, a]));
const same = (a: PdfAnnotation | undefined, b: PdfAnnotation | undefined) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Finds the sidecar for a PDF: the file named after it, else a note whose `annotation-target`
 * links to it (the sidecar of a PDF that was moved or renamed), else the conventional name.
 */
export function findSidecar(app: App, pdfPath: string): string {
  const conventional = sidecarPathFor(pdfPath);
  if (app.vault.exists(conventional)) return conventional;
  try {
    for (const b of app.metadata.backlinks(pdfPath)) {
      if (b.refs.some((r) => r.frontmatterKey === 'annotation-target') && b.source.endsWith('.md')) return b.source;
    }
  } catch {
    // The index may not be ready; the conventional name is the answer then.
  }
  return conventional;
}

/**
 * The sidecar to read and write. A note that only shares the conventional name (no format key, no
 * annotation lines) is left alone, and the annotations go to "X.annotations 2.md" and so on.
 * `skipped` names the note that was passed over, for a notice.
 */
export async function resolveSidecar(app: App, pdfPath: string): Promise<{ path: string; skipped?: string }> {
  const first = findSidecar(app, pdfPath);
  if (first !== sidecarPathFor(pdfPath)) return { path: first };
  const stem = first.slice(0, -'.md'.length);
  let skipped: string | undefined;
  for (let n = 1; n < 50; n++) {
    const path = n === 1 ? first : `${stem} ${n}.md`;
    if (!app.vault.exists(path)) return { path, skipped };
    let text = '';
    try {
      text = await app.vault.read(path);
    } catch {
      continue;
    }
    if (isSidecarText(text)) return { path, skipped };
    skipped ??= path;
  }
  return { path: first, skipped };
}

/**
 * The annotations of one PDF, kept in its sidecar note. Edits apply at once and save after a short
 * pause. A change to the file from elsewhere (sync, an editor, Git) merges with unsaved edits by
 * annotation id instead of overwriting either side.
 */
export class AnnotationStore {
  readonly sidecar: Accessor<Sidecar>;
  private set: (s: Sidecar) => void;
  readonly canUndo: Accessor<boolean>;
  readonly canRedo: Accessor<boolean>;
  private setCanUndo: (v: boolean) => void;
  private setCanRedo: (v: boolean) => void;
  readonly loaded: Promise<void>;
  path: string;
  /** What the file held after our last read or write: the base for three-way merges. */
  private base: Sidecar = emptySidecar();
  private lastText: string | null = null;
  private dirty = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private saving: Promise<void> = Promise.resolve();
  private undoStack: { before: Snapshot; after: Snapshot }[] = [];
  private redoStack: { before: Snapshot; after: Snapshot }[] = [];
  private offs: (() => void)[] = [];
  private disposed = false;

  constructor(
    private app: App,
    public pdfPath: string,
    private onError: (msg: string) => void = () => {},
    private onNotice: (msg: string) => void = () => {},
  ) {
    [this.sidecar, this.set] = createSignal<Sidecar>(emptySidecar());
    [this.canUndo, this.setCanUndo] = createSignal(false);
    [this.canRedo, this.setCanRedo] = createSignal(false);
    this.path = findSidecar(app, pdfPath);
    this.loaded = this.read();
    this.offs.push(
      app.vault.on('modify', (e) => {
        if (e.path === this.path) void this.onExternal();
      }),
      app.vault.on('create', (e) => {
        if (e.path === this.path) void this.onExternal();
      }),
      app.vault.on('rename', (e, old) => {
        if (old === this.path) this.path = e.path;
        if (old === this.pdfPath) this.pdfPath = e.path;
      }),
    );
  }

  annotations(): PdfAnnotation[] {
    return this.sidecar().annotations;
  }

  get(id: string): PdfAnnotation | undefined {
    return this.sidecar().annotations.find((a) => a.id === id);
  }

  private async read(): Promise<void> {
    const found = await resolveSidecar(this.app, this.pdfPath);
    this.path = found.path;
    if (found.skipped) this.onNotice(`"${found.skipped}" is not a Tessera annotations file, so annotations are saved in "${found.path}".`);
    if (!this.app.vault.exists(this.path)) return;
    try {
      const text = await this.app.vault.read(this.path);
      const s = parseSidecar(text);
      this.base = s;
      this.lastText = text;
      this.set(s);
      // A file left with conflict markers is written back merged.
      if (s.hadConflict) this.schedule();
    } catch (err) {
      this.onError(`Could not read the annotations in "${this.path}": ${(err as Error).message}`);
    }
  }

  private async onExternal(): Promise<void> {
    await this.loaded;
    if (this.disposed) return;
    let text: string;
    try {
      text = await this.app.vault.read(this.path);
    } catch {
      return;
    }
    if (text === this.lastText) return;
    const theirs = parseSidecar(text);
    const merged = this.dirty ? mergeSidecars(this.sidecar(), theirs, this.base) : theirs;
    this.base = theirs;
    this.lastText = text;
    this.set(merged);
    if (this.dirty || theirs.hadConflict) this.schedule();
  }

  /** Applies an edit as one undo step. */
  change(fn: (s: Sidecar) => Sidecar): void {
    const before = snap(this.sidecar());
    const next = fn(this.sidecar());
    const after = snap(next);
    batch(() => {
      this.set(next);
      this.undoStack.push({ before, after });
      if (this.undoStack.length > MAX_UNDO) this.undoStack.shift();
      this.redoStack = [];
      this.syncFlags();
    });
    this.schedule();
  }

  add(a: PdfAnnotation): void {
    this.change((s) => upsertAnnotation(s, a));
  }

  update(id: string, patch: Partial<PdfAnnotation>): void {
    const cur = this.get(id);
    if (!cur) return;
    const next = { ...cur, ...patch, modified: new Date().toISOString() };
    if (same(cur, { ...next, modified: cur.modified })) return;
    this.change((s) => upsertAnnotation(s, next));
  }

  /**
   * Moves an annotation to where its text now is, after the PDF changed. It is saved and merges
   * like any edit but is not an undo step: undo would put the mark back in the wrong place.
   */
  reanchor(id: string, patch: Pick<PdfAnnotation, 'page' | 'chars' | 'rects'>): void {
    const cur = this.get(id);
    if (!cur) return;
    this.set(upsertAnnotation(this.sidecar(), { ...cur, ...patch, modified: new Date().toISOString() }));
    this.schedule();
  }

  remove(id: string): void {
    if (!this.get(id)) return;
    this.change((s) => deleteAnnotation(s, id));
  }

  setFingerprint(fp: string): void {
    if (!fp || this.sidecar().fingerprint === fp) return;
    // Recorded once the file exists; it is not an edit the user would undo.
    this.set({ ...this.sidecar(), fingerprint: fp });
    if (this.sidecar().annotations.length) this.schedule();
  }

  /** Moves the current state toward `target` for every id that differs, so merges in between survive. */
  private restore(target: Snapshot): void {
    const now = new Date().toISOString();
    let s = this.sidecar();
    const ids = new Set([...target.keys(), ...s.annotations.map((a) => a.id)]);
    for (const id of ids) {
      const want = target.get(id);
      const cur = s.annotations.find((a) => a.id === id);
      if (want && !same(want, cur)) s = upsertAnnotation(s, { ...want, modified: now });
      else if (!want && cur) s = deleteAnnotation(s, id, now);
    }
    this.set(s);
    this.schedule();
  }

  undo(): boolean {
    const step = this.undoStack.pop();
    if (!step) return false;
    this.restore(step.before);
    this.redoStack.push(step);
    this.syncFlags();
    return true;
  }

  redo(): boolean {
    const step = this.redoStack.pop();
    if (!step) return false;
    this.restore(step.after);
    this.undoStack.push(step);
    this.syncFlags();
    return true;
  }

  private syncFlags(): void {
    this.setCanUndo(this.undoStack.length > 0);
    this.setCanRedo(this.redoStack.length > 0);
  }

  private schedule(): void {
    this.dirty = true;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), SAVE_DELAY_MS);
  }

  /** Writes pending edits now. */
  flush(): Promise<void> {
    clearTimeout(this.timer);
    if (!this.dirty) return this.saving;
    this.saving = this.saving.then(() => this.write());
    return this.saving;
  }

  private async write(): Promise<void> {
    if (!this.dirty) return;
    await this.loaded;
    this.dirty = false;
    const vault = this.app.vault;
    try {
      if (!vault.exists(this.path)) {
        const s = this.sidecar();
        // Nothing to keep: no file until the first annotation.
        if (!s.annotations.length && !s.deleted.length) return;
        const text = serializeSidecar(this.pdfPath, s);
        this.lastText = text;
        this.base = s;
        await vault.create(this.path, text);
        return;
      }
      let merged: Sidecar | null = null;
      const text = await vault.process(this.path, (disk) => {
        const ours = this.sidecar();
        merged = disk === this.lastText ? ours : mergeSidecars(ours, parseSidecar(disk), this.base);
        return serializeSidecar(this.pdfPath, merged);
      });
      this.lastText = text;
      this.base = merged!;
      if (merged !== this.sidecar()) this.set(merged!);
    } catch (err) {
      this.dirty = true;
      this.onError(`Could not save annotations to "${this.path}": ${(err as Error).message}`);
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    for (const off of this.offs) off();
    await this.flush();
  }
}
