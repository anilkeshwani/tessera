import { ChangeSet, Text } from '@codemirror/state';
import type { App } from '@/core/app';
import type { VaultEntry } from '@/core/vault';
import { basename, dirname, joinPath } from '@/core/path';
import { diffLines, merge3, splitLines } from '@/core/sync/diff3';
import { createConflictCopy } from '@/core/remote/conflictCopy';
import { fsErrorCode, isOfflineCode } from '@/core/remote/fsErrorCode';
import type { PendingJournal } from '@/core/remote/pendingJournal';
import { writeExpect } from '@/core/remote/writeExpect';

/**
 * Reads and writes a note's text in place of the vault, for files stored in another form (an
 * encrypted note). The text never passes through the vault or the remote journal.
 */
export interface DocCodec {
  matches(path: string): boolean;
  read(path: string): Promise<string>;
  write(path: string, text: string): Promise<void>;
  /** Saves a conflict copy of `text` beside `path` and returns the copy's path. */
  writeCopy(path: string, text: string, when: Date): Promise<string>;
}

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
/** How long an externally deleted dirty note waits for a matching create, which marks a rename. */
export const RENAME_WINDOW = 1500;
/** Saves to a remote vault that the server refuses as changed, merged and tried again, before giving up until the next edit. */
export const MAX_CONFLICT_RETRIES = 3;
/**
 * A remote save running longer than this journals the buffer. After a network drop a call can hang
 * until the connection's liveness limit, and a quit in that gap would lose the edits.
 */
export const SAVE_STALL_DELAY = 1000;
/** How long a flush request waits for a remote save after the buffer is journaled. */
export const FLUSH_SAVE_WAIT = 1000;

/**
 * Changes that turn `a` into `b`, one replacement per differing run of lines (each trimmed to its
 * smallest character range), so a merge leaves cursors and selections outside the edits in place.
 */
export function lineChanges(a: string, b: string): { from: number; to: number; insert: string }[] {
  const A = splitLines(a);
  const B = splitLines(b);
  const offA = [0];
  for (const l of A) offA.push(offA[offA.length - 1] + l.length);
  const out: { from: number; to: number; insert: string }[] = [];
  for (const h of diffLines(A, B)) {
    const from = offA[h.aStart];
    const to = offA[h.aEnd];
    const c = minimalChange(a.slice(from, to), B.slice(h.bStart, h.bEnd).join(''));
    if (c) out.push({ from: from + c.from, to: from + c.to, insert: c.insert });
  }
  return out;
}

/** "Note (conflict 2026-12-03 1405).md" beside `path`, numbered when that name is taken. */
export function editorConflictPath(path: string, when: Date, exists: (p: string) => boolean): string {
  const name = basename(path);
  const dot = name.lastIndexOf('.');
  const stemPart = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())} ${pad(when.getHours())}${pad(when.getMinutes())}`;
  const base = joinPath(dirname(path), `${stemPart} (conflict ${stamp})`);
  let candidate = base + ext;
  for (let i = 2; exists(candidate); i++) candidate = `${base} ${i}${ext}`;
  return candidate;
}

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
  private lineSep: '\n' | '\r\n' = '\n';
  /** Text last read from or written to disk: the base of a three-way merge with an external change. */
  private diskText = '';
  /** The file was deleted outside the app while the buffer had unsaved edits; the next save re-creates it. */
  missingOnDisk = false;
  /**
   * Disk text that conflicted with the buffer and still needs its conflict copy. Saves wait for the
   * copy, because writing the buffer first would destroy the only version of that text on disk.
   */
  private pendingCopy: string | null = null;
  /** The merge base from before the conflict that `pendingCopy` waits on; the journal records it. */
  private copyBase: string | null = null;
  /** Remote vaults only: base of the last journal record this model wrote or adopted. */
  private journalBase: string | null | undefined;
  /** Remote vaults only: text of a write whose outcome is unknown (it timed out), so it may be on the server. */
  private lostWrite: string | null = null;
  /** Remote vaults only: the text and base of the write in flight, for a journal record made meanwhile. */
  private sending: { text: string; base: string | null } | null = null;
  /** Remote vaults only: the current save has run longer than `SAVE_STALL_DELAY`. */
  private stalled = false;
  private held = false;
  private version = 0;
  private savedVersion = 0;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private eventTimer: ReturnType<typeof setTimeout> | undefined;
  /** Serializes every disk read-merge-write of this note, so a save never races a merge. */
  private saving: Promise<void> = Promise.resolve();
  /** Writes in flight; vault `modify` events during them may be our own echo. */
  private writing = 0;
  /** A `modify` event arrived during a write; the disk is checked again once the write ends. */
  private recheck = false;
  disposed = false;

  /** `journal` is set for a remote vault only; a local vault saves exactly as without it. */
  constructor(private app: App, public path: string, private journal?: Promise<PendingJournal | null>, private codec?: DocCodec) {
    if (codec) this.journal = undefined;
    this.loaded = this.load();
  }

  private async load(): Promise<void> {
    try {
      const text = await this.readText(this.path);
      this.diskText = text;
      this.setText(text);
    } catch (err) {
      this.loadError = err instanceof Error ? err : new Error(String(err));
    }
    if (this.journal) await this.adopt();
  }

  private setText(text: string): void {
    this.lineSep = text.includes('\r\n') ? '\r\n' : '\n';
    this.doc = Text.of(text.split(/\r?\n/));
  }

  /**
   * Opens a journaled note with its offline edits: the journal text as a dirty buffer over the
   * journal's base, so the next save merges whatever the server has now.
   */
  private async adopt(): Promise<void> {
    const journal = await this.journal;
    const rec = journal?.get(this.path);
    if (!journal || !rec) return;
    if (!this.loadError && rec.text === this.diskText) return void (await journal.remove(this.path, rec));
    this.loadError = null;
    this.diskText = rec.baseText ?? '';
    this.missingOnDisk = rec.baseText === null;
    this.journalBase = rec.baseText;
    this.lostWrite = rec.sentText ?? null;
    this.setText(rec.text);
    this.version++;
    this.scheduleSave();
  }

  get dirty(): boolean {
    return this.version !== this.savedVersion;
  }

  text(): string {
    return this.doc.sliceString(0, this.doc.length, this.lineSep);
  }

  get lineSeparator(): '\n' | '\r\n' {
    return this.lineSep;
  }

  setLineSeparator(separator: '\n' | '\r\n'): void {
    if (this.lineSep === separator) return;
    this.lineSep = separator;
    this.version++;
    this.scheduleSave();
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
    this.eventTimer = setTimeout(() => this.announce(), CHANGED_EVENT_DELAY);
  }

  private announce(): void {
    this.eventTimer = undefined;
    window.dispatchEvent(new CustomEvent('tessera:doc-changed', { detail: { path: this.path } }));
  }

  /** Sends a debounced `tessera:doc-changed` now, while the model is still registered for readers of it. */
  announcePending(): void {
    if (this.eventTimer === undefined) return;
    clearTimeout(this.eventTimer);
    this.announce();
  }

  scheduleSave(): void {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => void this.flush(), SAVE_DELAY);
  }

  /** Writes pending edits now. Safe to call repeatedly; saves are serialized. */
  flush(): Promise<void> {
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    if (!this.dirty || this.loadError || this.held) return this.saving;
    // A stalled save holds the chain, so edits typed meanwhile go to the journal at once.
    if (this.stalled) void this.journalNow();
    this.saving = this.saving.then(() => this.write()).catch((err) => {
      console.error('save failed', err);
      this.app.ui.notice(`Could not save "${this.path}": ${err instanceof Error ? err.message : String(err)}`, { kind: 'error' });
    });
    return this.saving;
  }

  /**
   * Flush for a closing window or a quitting app. A remote vault journals unsaved text first, then
   * waits for the save at most `FLUSH_SAVE_WAIT`, so a save hung on a dropped network cannot hold
   * the window and the journal keeps the text. When the journal write fails it waits for the save,
   * as a local vault always does.
   */
  flushForExit(): Promise<void> {
    const saved = this.flush();
    if (!this.journal || !this.dirty || this.loadError) return saved;
    return this.journalNow().then((kept) => (kept ? Promise.race([saved, new Promise<void>((r) => setTimeout(r, FLUSH_SAVE_WAIT))]) : saved));
  }

  /**
   * Remote vaults only: journals the buffer now, outside the save chain, which may be stuck on the
   * network. True when the journal holds the text.
   */
  private journalNow(): Promise<boolean> {
    if (!this.journal || !this.dirty || this.loadError || this.disposed) return Promise.resolve(false);
    return this.toJournal(this.sending).catch((err) => {
      console.error('journaling unsaved edits failed', err);
      return false;
    });
  }

  private readText(path: string): Promise<string> {
    return this.codec ? this.codec.read(path) : this.app.vault.read(path);
  }

  private async readDisk(): Promise<string | null> {
    return (await this.readForSave()).text;
  }

  /** The disk text, or null with `gone` set when the file does not exist (as opposed to being unreadable). */
  private async readForSave(): Promise<{ text: string | null; gone: boolean }> {
    try {
      return { text: await this.readText(this.path), gone: false };
    } catch (err) {
      return { text: null, gone: fsErrorCode(err) === 'ENOENT' };
    }
  }

  private async write(): Promise<void> {
    if (!this.dirty) return;
    this.writing++;
    // The pre-write read can hang as well as the write, so the clock starts here.
    const stall = this.journal
      ? setTimeout(() => {
        this.stalled = true;
        void this.journalNow();
      }, SAVE_STALL_DELAY)
      : undefined;
    try {
      // Not connected: the write is likely to fail or hang, so the text is made durable first.
      const state = this.journal && (await this.journal)?.connection;
      if (state && state !== 'connected') await this.journalNow();
      // The watcher reports external writes late (and a sync only after its whole run), so the
      // disk is compared with the merge base right before overwriting it.
      let { text: disk, gone } = await this.readForSave();
      for (let retry = 0; ; retry++) {
        if (disk !== null && disk === this.lostWrite) this.diskText = disk;
        this.lostWrite = null;
        const merged = disk !== null && disk !== this.diskText;
        if (merged) {
          await this.mergeExternal(disk!);
          if (!this.dirty) return;
        }
        // After a merge the copy was just attempted; retrying at once would only repeat its notice.
        if (this.pendingCopy !== null && (merged || !(await this.saveConflictCopy()))) {
          if (this.journal) await this.toJournal();
          return;
        }
        const version = this.version;
        const text = this.text();
        try {
          if (this.codec) await this.codec.write(this.path, text);
          else if (!this.journal) await this.app.vault.modify(this.path, text);
          else {
            // The server checks the write against the text this save just read and merged, never
            // against a newer read by another part of the window.
            const base = disk !== null ? disk : gone || this.missingOnDisk ? null : this.diskText;
            this.sending = { text, base };
            await this.app.vault.modify(this.path, text, { expect: await writeExpect(base) });
          }
        } catch (err) {
          if (!this.journal) throw err;
          const sent = this.sending;
          this.sending = null;
          const next = await this.afterRemoteFailure(err, text, retry, sent);
          if (next === undefined) return;
          disk = next;
          gone = next === null;
          continue;
        }
        this.sending = null;
        this.diskText = text;
        this.missingOnDisk = false;
        this.savedVersion = Math.max(this.savedVersion, version);
        await this.afterRemoteSave(text);
        return;
      }
    } finally {
      clearTimeout(stall);
      this.stalled = false;
      this.writing--;
      if (this.writing === 0 && this.recheck) {
        this.recheck = false;
        void this.onModify();
      }
    }
  }

  /**
   * A remote save failed. Returns the server text to merge before trying again (null when the
   * file is gone and the retry re-creates it), or undefined when this save ends with the edits
   * journaled on this computer.
   */
  private async afterRemoteFailure(err: unknown, text: string, retry: number, sent: { text: string; base: string | null } | null): Promise<string | null | undefined> {
    const code = fsErrorCode(err);
    if (code === 'ETIMEDOUT') this.lostWrite = text;
    if (code === 'ECONFLICT' && retry < MAX_CONFLICT_RETRIES) {
      try {
        // The retry merges this text and expects it on the server.
        return await this.app.vault.read(this.path);
      } catch (e) {
        if (fsErrorCode(e) === 'ENOENT') {
          this.keepAfterDelete();
          return null;
        }
        if (!isOfflineCode(fsErrorCode(e))) throw e;
      }
    } else if (code === 'ECONFLICT') {
      this.app.ui.notice(`"${this.path}" keeps changing on the server and could not be saved. Your edits stay open and are saved again on your next edit or when you return to the window.`, { kind: 'error' });
    } else if (!isOfflineCode(code)) throw err;
    // A write cut off by a disconnect or a timeout may still have landed.
    await this.toJournal(isOfflineCode(code) ? sent : null);
    return undefined;
  }

  /**
   * A remote write of `text` succeeded. A clean buffer drops its journal record; edits typed since
   * the write began (and journaled meanwhile) stay, now based on the text the server holds.
   */
  private async afterRemoteSave(text: string): Promise<void> {
    const journal = await this.journal;
    const rec = journal?.get(this.path);
    if (!journal || !rec) {
      this.journalBase = undefined;
      return;
    }
    if (!this.dirty) {
      this.journalBase = undefined;
      await journal.remove(this.path, rec);
      return;
    }
    this.journalBase = text;
    await journal.put(this.path, rec.text, text, { baseStat: this.app.vault.get(this.path)?.stat ?? null, rebase: true });
  }

  /**
   * Keeps the buffer in the remote vault's offline journal, with the server text its edits are based
   * on. `sending` is a write in flight, which may land: its base is the base, and its text is kept.
   */
  private async toJournal(sending?: { text: string; base: string | null } | null): Promise<boolean> {
    const journal = await this.journal;
    if (!journal) return false;
    const base = this.pendingCopy !== null ? this.copyBase : sending ? sending.base : this.missingOnDisk ? null : this.diskText;
    const rebase = this.journalBase !== undefined && this.journalBase !== base;
    this.journalBase = base;
    await journal.put(this.path, this.text(), base, { baseStat: this.app.vault.get(this.path)?.stat ?? null, rebase, sentText: sending?.text });
    return true;
  }

  /** Vault reported a modification of this path. */
  onModify(): Promise<void> {
    if (this.disposed) return this.saving;
    if (this.writing > 0) {
      this.recheck = true;
      return this.saving;
    }
    this.saving = this.saving.then(() => this.syncFromDisk()).catch((err) => console.error('reload failed', err));
    return this.saving;
  }

  private async syncFromDisk(): Promise<void> {
    if (this.disposed || this.loadError) return;
    const text = await this.readDisk();
    if (text === null) return;
    if (text === this.diskText) return;
    const current = this.text();
    if (text === current) {
      this.diskText = text;
      this.savedVersion = this.version;
      return;
    }
    if (this.dirty) {
      await this.mergeExternal(text);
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

  /**
   * Three-way merge of an external change into a dirty buffer, with the last known disk text as
   * base. A clean merge goes into the editor as ordinary remote changes, which keep cursor,
   * selection and undo history. Overlapping edits keep the buffer and save the disk version as a
   * conflict copy beside the note, so neither side's text is lost.
   */
  private async mergeExternal(theirs: string): Promise<void> {
    const norm = (t: string) => t.replace(/\r\n/g, '\n');
    const ours = this.doc.toString();
    const result = merge3(norm(this.diskText), ours, norm(theirs));
    const base = this.diskText;
    this.diskText = theirs;
    if (result.clean) {
      const spec = lineChanges(ours, result.text);
      if (spec.length) {
        const changes = ChangeSet.of(spec, this.doc.length);
        this.doc = changes.apply(this.doc);
        this.version++;
        for (const p of this.peers) p.applyReload(changes);
        this.changed();
      }
      if (this.doc.toString() === norm(theirs)) this.savedVersion = this.version;
      else this.scheduleSave();
      return;
    }
    if (this.pendingCopy === null) this.copyBase = base;
    this.pendingCopy = theirs;
    if (await this.saveConflictCopy()) this.scheduleSave();
  }

  /** Writes `pendingCopy` beside the note. False when that failed; saves stay paused until it works. */
  private async saveConflictCopy(): Promise<boolean> {
    const theirs = this.pendingCopy;
    if (theirs === null) return true;
    const path = this.path;
    const when = new Date();
    let copy: string;
    try {
      copy = this.codec ? await this.codec.writeCopy(path, theirs, when) : await createConflictCopy(this.app.vault, (exists) => editorConflictPath(path, when, exists), theirs);
    } catch (err) {
      clearTimeout(this.saveTimer);
      this.app.ui.notice(`"${path}" changed on disk and could not be merged or copied: ${err instanceof Error ? err.message : String(err)}. Your edits are not saved. Keep the note open: each save tries the copy again.`, { kind: 'error' });
      return false;
    }
    if (this.pendingCopy === theirs) this.pendingCopy = null;
    this.app.ui.notice(`"${path}" changed on disk while you were editing and the changes overlap. Your version stays open; the version on disk was saved as "${copy}".`, { timeout: 10000 });
    return true;
  }

  /** The file was deleted outside the app while the buffer had unsaved edits. */
  keepAfterDelete(): void {
    this.missingOnDisk = true;
    this.diskText = '';
    this.app.ui.notice(`"${this.path}" was deleted outside Tessera. Your unsaved edits are still open and the note will be re-created when it saves.`, { timeout: 10000 });
  }

  /** Holds autosave while a deleted note waits to learn whether it was renamed. */
  holdSaves(on: boolean): void {
    this.held = on;
    if (on) clearTimeout(this.saveTimer);
    else if (this.dirty) this.scheduleSave();
  }

  /** Text last known on disk, for rename detection. */
  get lastDiskText(): string {
    return this.diskText;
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
  /** The offline journal, loaded for a remote vault only. */
  private journal?: Promise<PendingJournal | null>;
  /** Dirty notes deleted outside the app, waiting briefly for a create that marks a rename. */
  private orphans = new Map<DocModel, { text: string; timer: ReturnType<typeof setTimeout> }>();

  constructor(private app: App) {
    if (app.vault.fs?.kind === 'remote') {
      const models = () => [...this.docs.values()].map((r) => r.model);
      this.journal = import('@/core/remote/pendingJournal')
        .then((m) => m.startPendingJournal(app, { open: (p) => this.get(p), openDocs: models, conflictPath: editorConflictPath }))
        .catch((err) => (console.error('offline journal unavailable', err), null));
    }
    this.offs.push(
      app.vault.on('modify', (e: VaultEntry) => void this.docs.get(e.path)?.model.onModify()),
      app.vault.on('rename', (e: VaultEntry, oldPath: string) => this.onRename(e.path, oldPath)),
      app.vault.on('delete', (e: VaultEntry, external?: boolean) => {
        const rec = this.docs.get(e.path);
        if (!rec) return;
        if (external && this.retains(e.path)) {
          this.awaitRename(rec.model);
          return;
        }
        rec.model.dispose();
        this.docs.delete(e.path);
        for (const p of [...rec.model.peers]) p.onDelete?.();
      }),
      app.vault.on('create', (e: VaultEntry) => this.onCreate(e)),
    );
    app.vault.retainOnExternalDelete = (path) => this.retains(path);
    this.offs.push(() => {
      if (app.vault.retainOnExternalDelete) app.vault.retainOnExternalDelete = undefined;
      for (const w of this.orphans.values()) clearTimeout(w.timer);
      this.orphans.clear();
    });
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

  private retains(path: string): boolean {
    const model = this.docs.get(path)?.model;
    return !!model && model.dirty && !model.loadError && !model.disposed;
  }

  /**
   * A watcher reports a rename as a delete plus a create. While a dirty note waits here its saves
   * are held, so a create with its last disk text moves it to the new path; otherwise it stays
   * open and the next save re-creates the old file.
   */
  private awaitRename(model: DocModel): void {
    const text = model.lastDiskText;
    model.holdSaves(true);
    const timer = setTimeout(() => this.settleOrphan(model), RENAME_WINDOW);
    this.orphans.set(model, { text, timer });
  }

  /** Stops waiting for a rename: the note was deleted, and its edits save to the old path. */
  private settleOrphan(model: DocModel): void {
    const w = this.orphans.get(model);
    if (!w) return;
    clearTimeout(w.timer);
    this.orphans.delete(model);
    model.keepAfterDelete();
    model.holdSaves(false);
  }

  private onCreate(e: VaultEntry): void {
    const model = this.docs.get(e.path)?.model;
    if (!model) return void this.matchRename(e);
    // The open note's own path came back (an atomic save, or a sync that deleted and re-wrote it):
    // merge what is there now instead of treating the note as deleted.
    const w = this.orphans.get(model);
    if (w) {
      clearTimeout(w.timer);
      this.orphans.delete(model);
      model.holdSaves(false);
    }
    void model.onModify();
  }

  private async matchRename(e: VaultEntry): Promise<void> {
    if (e.isFolder || !this.orphans.size || this.docs.has(e.path)) return;
    // An empty file says nothing about where a note went; new notes start empty.
    if (![...this.orphans.values()].some((w) => w.text !== '')) return;
    // An encrypted note's bytes say nothing a plaintext buffer can match.
    if (this.codecFor(e.path)) return;
    let text: string;
    try {
      text = await this.app.vault.read(e.path);
    } catch {
      return;
    }
    for (const [model, w] of this.orphans) {
      if (!w.text || w.text !== text || this.docs.get(model.path)?.model !== model || this.docs.has(e.path)) continue;
      clearTimeout(w.timer);
      this.orphans.delete(model);
      this.onRename(e.path, model.path);
      model.holdSaves(false);
      return;
    }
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

  private codecs: DocCodec[] = [];

  /** Routes the text of matching paths through `codec`. Open documents keep their codec. */
  registerCodec(codec: DocCodec): () => void {
    this.codecs.push(codec);
    return () => {
      this.codecs = this.codecs.filter((c) => c !== codec);
    };
  }

  private codecFor(path: string): DocCodec | undefined {
    return this.codecs.find((c) => c.matches(path));
  }

  acquire(path: string): DocModel {
    let rec = this.docs.get(path);
    if (!rec) this.docs.set(path, (rec = { model: new DocModel(this.app, path, this.journal, this.codecFor(path)), refs: 0 }));
    rec.refs++;
    return rec.model;
  }

  /** Drops a reference. The model stays registered until its final save completes. */
  release(model: DocModel): void {
    const rec = this.docs.get(model.path);
    if (!rec || rec.model !== model) return;
    rec.refs--;
    if (rec.refs > 0) return;
    this.settleOrphan(model);
    void model.flush().finally(() => {
      const now = this.docs.get(model.path);
      if (now && now.model === model && now.refs <= 0) {
        model.announcePending();
        this.docs.delete(model.path);
        model.dispose();
      }
    });
  }

  /** For a closing window or a quitting app: see `DocModel.flushForExit`. */
  flushAll(): Promise<void> {
    for (const model of [...this.orphans.keys()]) this.settleOrphan(model);
    return Promise.all([...this.docs.values()].map((r) => r.model.flushForExit())).then(() => undefined);
  }

  dispose(): void {
    void this.flushAll();
    void this.journal?.then((j) => j?.dispose());
    for (const off of this.offs) off();
    this.offs = [];
  }
}
