import type { FileResult, LockInfo } from './service';

export interface AutoEncryptDeps {
  lockOf(path: string): LockInfo | undefined;
  isUnlocked(lockId: string): boolean;
  isEncrypted(path: string): boolean;
  exists(path: string): boolean;
  encryptFile(lock: LockInfo, path: string): Promise<FileResult>;
  /** Tells the user that `path` stays unencrypted inside a lock, and why. Must not fade on its own. */
  warn(path: string, reason: string): void;
}

const RETRIES = 3;

/**
 * Encrypts files made or moved into an unlocked folder lock in Tessera, after a short delay so
 * whoever made the file can finish writing it. It fails closed: locking waits for pending work
 * (`flush`), and a file that cannot be encrypted is reported through `warn`, never dropped.
 */
export class AutoEncrypter {
  private pending = new Map<string, ReturnType<typeof setTimeout>>();
  private running = new Set<Promise<void>>();

  constructor(
    private d: AutoEncryptDeps,
    private delayMs = 300,
  ) {}

  created(path: string): void {
    this.cancel(path);
    const lock = this.d.lockOf(path);
    if (!lock || lock.kind !== 'folder' || this.d.isEncrypted(path)) return;
    if (!this.d.isUnlocked(lock.id)) return this.d.warn(path, 'the folder is locked');
    this.pending.set(path, setTimeout(() => void this.run(path), this.delayMs));
  }

  renamed(from: string, to: string): void {
    this.cancel(from);
    this.created(to);
  }

  removed(path: string): void {
    this.cancel(path);
  }

  pendingCount(): number {
    return this.pending.size + this.running.size;
  }

  /** Runs the pending work of one lock (or of every lock) now and waits for all of it. */
  async flush(lockId?: string): Promise<void> {
    for (const path of [...this.pending.keys()]) if (!lockId || this.d.lockOf(path)?.id === lockId) void this.run(path);
    await Promise.all([...this.running]);
  }

  private cancel(path: string): void {
    clearTimeout(this.pending.get(path));
    this.pending.delete(path);
  }

  private run(path: string): Promise<void> {
    this.cancel(path);
    const job = this.encrypt(path).finally(() => this.running.delete(job));
    this.running.add(job);
    return job;
  }

  private async encrypt(path: string): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      if (!this.d.exists(path)) return;
      const lock = this.d.lockOf(path);
      if (!lock || lock.kind !== 'folder' || this.d.isEncrypted(path)) return;
      if (!this.d.isUnlocked(lock.id)) return this.d.warn(path, 'the folder was locked first');
      try {
        const r = await this.d.encryptFile(lock, path);
        if (r.state === 'failed') this.d.warn(path, r.error ?? 'unknown error');
        return;
      } catch (err) {
        // Usually an edit landed while it was being encrypted: try again with the new text.
        if (attempt >= RETRIES) return this.d.warn(path, (err as Error).message);
      }
    }
  }
}
