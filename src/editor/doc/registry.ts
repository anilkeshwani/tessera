import { ChangeSet, Text } from '@codemirror/state';
import type { App } from '@/core/app';
import type { VaultEntry } from '@/core/vault';

/** A consumer of a shared document: an editor view or a reading view. */
export interface DocPeer {
  /** Changes made by another peer, already applied to `model.doc`. */
  applyRemote(changes: ChangeSet): void;
  /** The file changed on disk and the buffer was clean: replace content with `changes`. */
  applyReload(changes: ChangeSet): void;
  onRename?(path: string, oldPath: string): void;
  onDelete?(): void;
}

const SAVE_DELAY = 1000;
const CHANGED_EVENT_DELAY = 300;

/** Smallest single replacement that turns `a` into `b`, so reloads keep cursors and scroll stable. */
export function minimalChange(a: string, b: string): { from: number; to: number; insert: string } | null {
  if (a === b) return null;
  let start = 0;
  const max = Math.min(a.length, b.length);
  while (start < max && a.charCodeAt(start) === b.charCodeAt(start)) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a.charCodeAt(endA - 1) === b.charCodeAt(endB - 1)) {
    endA--;
    endB--;
  }
  return { from: start, to: endA, insert: b.slice(start, endB) };
}

/**
 * One open Markdown file shared by every tab that shows it. Holds the text as a CodeMirror `Text`
 * (a rope, so keystrokes never copy the whole file), tracks dirtiness with version counters and
 * owns autosave.
 */
export class DocModel {
  doc: Text = Text.empty;
  readonly peers = new Set<DocPeer>();
  /** Plain listeners (reading views, status bar) called after any content change. */
  readonly listeners = new Set<() => void>();
  readonly loaded: Promise<void>;
  loadError: Error | null = null;
  private lineSep = '\n';
  /** Text last read from or written to disk. */
  private diskText = '';
  private version = 0;
  private savedVersion = 0;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private eventTimer: ReturnType<typeof setTimeout> | undefined;
  private saving: Promise<void> = Promise.resolve();
  /** Writes in flight; vault `modify` events during them are our own echo. */
  private writing = 0;
  disposed = false;

  constructor(private app: App, public path: string) {
    this.loaded = this.load();
  }

  private async load(): Promise<void> {
    try {
      const text = await this.app.vault.read(this.path);
      this.diskText = text;
      this.lineSep = text.includes('\r\n') ? '\r\n' : '\n';
      this.doc = Text.of(text.split(/\r?\n/));
    } catch (err) {
      this.loadError = err instanceof Error ? err : new Error(String(err));
    }
  }

  get dirty(): boolean {
    return this.version !== this.savedVersion;
  }

  text(): string {
    return this.doc.sliceString(0, this.doc.length, this.lineSep);
  }

  /** Called by the peer that made an edit. */
  applyLocal(from: DocPeer | null, changes: ChangeSet, doc?: Text): void {
    this.doc = doc ?? changes.apply(this.doc);
    this.version++;
    for (const p of this.peers) if (p !== from) p.applyRemote(changes);
    this.changed();
    this.scheduleSave();
  }

  /** Replaces the content from outside an editor (properties, task toggles in reading view). */
  replace(from: number, to: number, insert: string): void {
    const changes = ChangeSet.of([{ from, to, insert }], this.doc.length);
    this.applyLocal(null, changes);
  }

  private changed(): void {
    for (const fn of this.listeners) fn();
    clearTimeout(this.eventTimer);
    this.eventTimer = setTimeout(() => {
      window.dispatchEvent(new CustomEvent('tessera:doc-changed', { detail: { path: this.path } }));
    }, CHANGED_EVENT_DELAY);
  }

  scheduleSave(): void {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => void this.flush(), SAVE_DELAY);
  }

  /** Writes pending edits now. Safe to call repeatedly; saves are serialized. */
  flush(): Promise<void> {
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    if (!this.dirty || this.loadError) return this.saving;
    this.saving = this.saving.then(() => this.write()).catch((err) => {
      console.error('save failed', err);
      this.app.ui.notice(`Could not save "${this.path}": ${err instanceof Error ? err.message : String(err)}`, { kind: 'error' });
    });
    return this.saving;
  }

  private async write(): Promise<void> {
    if (!this.dirty) return;
    const version = this.version;
    const text = this.text();
    this.writing++;
    try {
      await this.app.vault.modify(this.path, text);
      this.diskText = text;
      this.savedVersion = Math.max(this.savedVersion, version);
    } finally {
      this.writing--;
    }
  }

  /** Vault reported a modification of this path. */
  async onModify(): Promise<void> {
    if (this.writing > 0 || this.disposed) return;
    let text: string;
    try {
      text = await this.app.vault.read(this.path);
    } catch {
      return;
    }
    if (text === this.diskText) return;
    const current = this.text();
    if (text === current) {
      this.diskText = text;
      this.savedVersion = this.version;
      return;
    }
    if (this.dirty) {
      // Keep the buffer: the user's unsaved typing wins, and the next save overwrites the disk copy.
      this.diskText = text;
      this.app.ui.notice(`"${this.path}" changed on disk. Your unsaved edits were kept.`);
      this.scheduleSave();
      return;
    }
    const change = minimalChange(this.doc.toString(), text.replace(/\r\n/g, '\n'));
    this.diskText = text;
    if (!change) return;
    const changes = ChangeSet.of([change], this.doc.length);
    this.doc = changes.apply(this.doc);
    this.version++;
    this.savedVersion = this.version;
    for (const p of this.peers) p.applyReload(changes);
    this.changed();
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.saveTimer);
    clearTimeout(this.eventTimer);
  }
}

/** Per-vault registry of open documents keyed by path, with reference counting. */
export class DocRegistry {
  private docs = new Map<string, { model: DocModel; refs: number }>();
  private offs: (() => void)[] = [];

  constructor(private app: App) {
    this.offs.push(
      app.vault.on('modify', (e: VaultEntry) => void this.docs.get(e.path)?.model.onModify()),
      app.vault.on('rename', (e: VaultEntry, oldPath: string) => this.onRename(e.path, oldPath)),
      app.vault.on('delete', (e: VaultEntry) => {
        const rec = this.docs.get(e.path);
        if (!rec) return;
        rec.model.dispose();
        this.docs.delete(e.path);
        for (const p of [...rec.model.peers]) p.onDelete?.();
      }),
    );
    const onHide = () => {
      if (document.visibilityState === 'hidden') void this.flushAll();
    };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onHide);
    this.offs.push(() => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onHide);
    });
  }

  private onRename(path: string, oldPath: string): void {
    const rec = this.docs.get(oldPath);
    if (!rec) return;
    this.docs.delete(oldPath);
    this.docs.set(path, rec);
    rec.model.path = path;
    for (const p of rec.model.peers) p.onRename?.(path, oldPath);
  }

  get(path: string): DocModel | undefined {
    return this.docs.get(path)?.model;
  }

  acquire(path: string): DocModel {
    let rec = this.docs.get(path);
    if (!rec) this.docs.set(path, (rec = { model: new DocModel(this.app, path), refs: 0 }));
    rec.refs++;
    return rec.model;
  }

  /** Drops a reference. The model stays registered until its final save completes. */
  release(model: DocModel): void {
    const rec = this.docs.get(model.path);
    if (!rec || rec.model !== model) return;
    rec.refs--;
    if (rec.refs > 0) return;
    void model.flush().finally(() => {
      const now = this.docs.get(model.path);
      if (now && now.model === model && now.refs <= 0) {
        this.docs.delete(model.path);
        model.dispose();
      }
    });
  }

  flushAll(): Promise<void> {
    return Promise.all([...this.docs.values()].map((r) => r.model.flush())).then(() => undefined);
  }

  dispose(): void {
    void this.flushAll();
    for (const off of this.offs) off();
    this.offs = [];
  }
}
