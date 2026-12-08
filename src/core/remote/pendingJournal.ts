/**
 * Edits to notes of a remote vault that could not reach the server, kept in IndexedDB
 * (`tessera-pending:<vaultId>`, one record per path) until a write confirms them. Loaded only for
 * remote vaults, by the editor's document registry.
 */
import { createStore, del, set, values } from 'idb-keyval';
import type { App } from '@/core/app';
import type { FileStat } from '@/core/fs/VaultFS';
import { merge3 } from '@/core/sync/diff3';
import { createConflictCopy } from './conflictCopy';
import { fsErrorCode, isOfflineCode } from './fsErrorCode';
import { setPendingChanges } from './pendingCount';
import { remoteVaultId } from './reconnect';
import { writeExpect } from './writeExpect';

export interface JournalRecord {
  path: string;
  /** The full text of the note as the user left it. */
  text: string;
  /** The last known server text the edits are based on; null for a note the server did not have. */
  baseText: string | null;
  /** The vault's stat of that server text, when known. */
  baseStat: FileStat | null;
  /**
   * The text of a write that was in flight when the record was made. It may have reached the
   * server, so server text equal to it counts as the base.
   */
  sentText?: string;
  savedAt: number;
}

export interface JournalStore {
  all(): Promise<JournalRecord[]>;
  put(rec: JournalRecord): Promise<void>;
  delete(path: string): Promise<void>;
}

/** An editor's document, as the journal sees it. Its own save path journals and clears records. */
export interface OpenDoc {
  readonly loaded: Promise<void>;
  readonly dirty: boolean;
  flush(): Promise<void>;
}

export interface JournalHooks {
  open(path: string): OpenDoc | undefined;
  openDocs(): OpenDoc[];
  /** Names the conflict copy, as the editor does for an overlapping external change. */
  conflictPath(path: string, when: Date, exists: (p: string) => boolean): string;
}

const MAX_CONFLICT_RETRIES = 3;

export function idbJournalStore(vaultId: string): JournalStore {
  const store = createStore(`tessera-pending:${vaultId}`, 'records');
  return {
    all: () => values<JournalRecord>(store),
    put: (rec) => set(rec.path, rec, store),
    delete: (path) => del(path, store),
  };
}

export function memoryJournalStore(initial: JournalRecord[] = []): JournalStore & { data: Map<string, JournalRecord> } {
  const data = new Map(initial.map((r) => [r.path, r]));
  return {
    data,
    all: async () => [...data.values()].map((r) => ({ ...r })),
    put: async (rec) => void data.set(rec.path, { ...rec }),
    delete: async (path) => void data.delete(path),
  };
}

const isRecord = (r: unknown): r is JournalRecord => {
  const o = r as Partial<JournalRecord> | null;
  return !!o && typeof o.path === 'string' && !!o.path && typeof o.text === 'string' && (o.baseText === null || typeof o.baseText === 'string') && (o.sentText === undefined || typeof o.sentText === 'string') && typeof o.savedAt === 'number';
};

export class PendingJournal {
  private records = new Map<string, JournalRecord>();
  private replaying: Promise<void> | null = null;
  private again = false;
  private offs: (() => void)[] = [];
  private disposed = false;
  private state: string | undefined;

  constructor(
    private app: App,
    private store: JournalStore,
    private hooks: JournalHooks,
    private now: () => number = Date.now,
  ) {}

  async load(): Promise<void> {
    for (const r of await this.store.all()) if (isRecord(r)) this.records.set(r.path, { ...r, baseStat: r.baseStat ?? null });
    this.count();
  }

  get size(): number {
    return this.records.size;
  }

  get(path: string): JournalRecord | undefined {
    return this.records.get(path);
  }

  /** The connection state last reported for the vault; undefined before the first report. */
  get connection(): string | undefined {
    return this.state;
  }

  /**
   * Stores the latest text of `path`. A later save keeps the base of the record it replaces, so
   * replay still merges against the server text the first offline edit started from; `rebase`
   * is for an editor that has since merged newer server text into its buffer.
   */
  async put(path: string, text: string, baseText: string | null, opts: { baseStat?: FileStat | null; rebase?: boolean; sentText?: string } = {}): Promise<void> {
    const prev = this.records.get(path);
    const keep = prev && !opts.rebase;
    const sentText = opts.sentText ?? (keep ? prev.sentText : undefined);
    const rec: JournalRecord = {
      path,
      text,
      baseText: keep ? prev.baseText : baseText,
      baseStat: keep ? prev.baseStat : (opts.baseStat ?? null),
      ...(sentText !== undefined ? { sentText } : {}),
      savedAt: this.now(),
    };
    this.records.set(path, rec);
    this.count();
    await this.store.put(rec);
  }

  /** Forgets `path` after its text reached the server; with `only`, unless a newer record replaced that one. */
  async remove(path: string, only?: JournalRecord): Promise<void> {
    const cur = this.records.get(path);
    if (!cur || (only && cur !== only)) return;
    this.records.delete(path);
    this.count();
    await this.store.delete(path);
  }

  private async rekey(from: string, to: string): Promise<void> {
    const rec = this.records.get(from);
    if (!rec || this.records.has(to)) return;
    const moved = { ...rec, path: to };
    this.records.delete(from);
    this.records.set(to, moved);
    await this.store.put(moved);
    await this.store.delete(from);
  }

  private count(): void {
    setPendingChanges(this.app, this.records.size);
  }

  /** Sends every record to the server. A call during a replay runs another one after it. */
  replay(): Promise<void> {
    if (this.replaying) {
      this.again = true;
      return this.replaying;
    }
    const run = async () => {
      do {
        this.again = false;
        await this.replayAll();
      } while (this.again && !this.disposed);
    };
    this.replaying = run().finally(() => (this.replaying = null));
    return this.replaying;
  }

  private async replayAll(): Promise<void> {
    // Open documents save through their own path, which merges, journals and clears records.
    for (const doc of this.hooks.openDocs()) if (doc.dirty) await doc.flush();
    for (const rec of [...this.records.values()]) {
      if (this.disposed) return;
      if (this.records.get(rec.path) !== rec) continue;
      const doc = this.hooks.open(rec.path);
      if (doc) {
        await doc.loaded;
        if (doc.dirty) {
          await doc.flush();
          continue;
        }
      }
      try {
        await this.replayOne(rec);
      } catch (err) {
        if (isOfflineCode(fsErrorCode(err))) return;
        console.error('replaying an offline edit failed', err);
        this.app.ui.notice(`Could not save the offline edits of "${rec.path}": ${err instanceof Error ? err.message : String(err)}. They stay on this computer and Tessera tries again when the connection returns.`, { kind: 'error' });
      }
    }
  }

  /** Read the server's text, then write, merge or keep the journal text as a conflict copy. */
  private async replayOne(rec: JournalRecord): Promise<void> {
    const { vault } = this.app;
    const path = rec.path;
    for (let attempt = 0; ; attempt++) {
      let server: string | null;
      try {
        server = await vault.read(path);
      } catch (err) {
        if (fsErrorCode(err) !== 'ENOENT') throw err;
        server = null;
      }
      // An editor that opened the note meanwhile adopted the record and saves it itself.
      if (this.records.get(path) !== rec || this.hooks.open(path)?.dirty) return;
      // Every write expects the server text just read, so a change made since then is merged on the next attempt.
      const expect = await writeExpect(server);
      try {
        if (server === null) {
          await vault.modify(path, rec.text, { expect });
          if (rec.baseText !== null) this.app.ui.notice(`"${path}" was deleted or moved on the server while you were offline. Your offline edits re-created it.`, { timeout: 10000 });
        } else if (server !== rec.text) {
          // A write that was in flight when the record was made may have landed: its text is then the base.
          const base = server === rec.sentText ? server : rec.baseText;
          const merged = base === null ? null : merge3(base, rec.text, server);
          if (merged?.clean) await vault.modify(path, merged.text, { expect });
          else {
            const when = new Date(this.now());
            const copy = await createConflictCopy(vault, (exists) => this.hooks.conflictPath(path, when, exists), rec.text);
            this.app.ui.notice(`"${path}" changed on the server while you were offline and the changes overlap. The server version stays; your offline version was saved as "${copy}".`, { timeout: 10000 });
          }
        }
      } catch (err) {
        if (fsErrorCode(err) === 'ECONFLICT' && attempt < MAX_CONFLICT_RETRIES) continue;
        throw err;
      }
      await this.remove(path, rec);
      return;
    }
  }

  /**
   * Replays when the connection comes up (and at once when it already is), retries dirty editors on
   * window focus and follows renames.
   */
  watch(vaultId: string): void {
    const native = typeof window === 'undefined' ? undefined : window.tesseraNative?.remote;
    const onState = (s: string) => {
      const was = this.state;
      this.state = s;
      if (s === 'connected' && was !== 'connected' && !this.disposed) void this.replay();
    };
    if (native) {
      this.offs.push(native.onStatus((id, st) => id === vaultId && onState(st.state)));
      void native.status(vaultId).then((st) => onState(st.state), () => {});
    }
    const onFocus = () => {
      for (const doc of this.hooks.openDocs()) if (doc.dirty) void doc.flush();
    };
    window.addEventListener('focus', onFocus);
    this.offs.push(
      () => window.removeEventListener('focus', onFocus),
      this.app.vault.on('rename', (e: { path: string }, oldPath: string) => void this.rekey(oldPath, e.path)),
    );
  }

  dispose(): void {
    this.disposed = true;
    for (const off of this.offs) off();
    this.offs = [];
  }
}

/** The journal of `app`'s remote vault with its records loaded, or null when the vault is not remote. */
export async function startPendingJournal(app: App, hooks: JournalHooks, store?: JournalStore): Promise<PendingJournal | null> {
  const id = remoteVaultId(app.vault.fs);
  if (!id) return null;
  const journal = new PendingJournal(app, store ?? idbJournalStore(id), hooks);
  await journal.load();
  journal.watch(id);
  return journal;
}
