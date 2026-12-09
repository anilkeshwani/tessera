import { createSignal } from 'solid-js';
import type { App } from '@/core/app';
import type { FsEvent } from '@/core/fs/VaultFS';
import { CONFIG_DIR } from '@/core/settings';
import type { SyncEngine } from '@/core/sync/engine';
import type { SyncConfig, SyncProgress, SyncResult } from '@/core/sync/types';
import { SHELL } from '@/platform/platform';
import { credentialStore, type CredentialStore } from './credentials';

/** Triggers and their defaults. Stored per device next to the connection settings. */
export interface SyncTriggers {
  onStart: boolean;
  /** Minutes between background syncs; 0 turns the timer off. */
  intervalMinutes: number;
  /** Seconds without edits before a sync; 0 turns it off. */
  idleSeconds: number;
  /** Mobile: sync when the app returns to the foreground and flush when it leaves. */
  onResume: boolean;
}

export const DEFAULT_TRIGGERS: SyncTriggers = { onStart: true, intervalMinutes: 10, idleSeconds: 60, onResume: true };

/** Time the app gets to push local commits when it moves to the background. */
const PAUSE_BUDGET_MS = 4000;
const START_DELAY_MS = 3000;

export type DeviceConfig = SyncConfig & { triggers?: Partial<SyncTriggers> };

export interface SyncStatus {
  state: 'off' | 'idle' | 'syncing' | 'error';
  progress?: SyncProgress;
  lastSync?: number;
  lastResult?: SyncResult;
  error?: string;
  /** True when retrying cannot help until the user changes something (bad token, unsafe remote). */
  needsAttention?: boolean;
  ahead?: number;
  behind?: number;
  /** Local edits seen since the last sync. */
  pendingEdits: number;
}

/**
 * Owns the sync engine of one vault and everything that starts a sync: the command, start-up, a
 * timer, an idle period after edits and (on mobile) the app moving between foreground and background.
 * The engine and isomorphic-git load on the first sync, so a vault without sync pays nothing.
 */
export class SyncController {
  readonly status: () => SyncStatus;
  private setStatus: (s: SyncStatus | ((p: SyncStatus) => SyncStatus)) => void;
  readonly config: () => DeviceConfig | null;
  private setConfig: (c: DeviceConfig | null) => void;
  private engine: SyncEngine | null = null;
  private engineFor: DeviceConfig | null = null;
  private store: CredentialStore | null = null;
  private interval: ReturnType<typeof setInterval> | undefined;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private startTimer: ReturnType<typeof setTimeout> | undefined;
  private offs: (() => void)[] = [];
  private editedDuringRun = new Set<string>();
  private disposed = false;

  constructor(private app: App) {
    [this.status, this.setStatus] = createSignal<SyncStatus>({ state: 'off', pendingEdits: 0 });
    [this.config, this.setConfig] = createSignal<DeviceConfig | null>(null);
  }

  triggers(): SyncTriggers {
    return { ...DEFAULT_TRIGGERS, ...(this.config()?.triggers ?? {}) };
  }

  async credentials(): Promise<CredentialStore> {
    return (this.store ??= await credentialStore(this.app.platform));
  }

  async init(): Promise<void> {
    const { readSyncConfig } = await import('@/core/sync/engine');
    const cfg = (await readSyncConfig(this.app.fs)) as DeviceConfig | null;
    if (this.disposed) return;
    this.setConfig(cfg);
    this.setStatus((s) => ({ ...s, state: cfg ? 'idle' : 'off' }));
    const onEdit = (path: string) => {
      if (!this.config() || path.startsWith('.git/') || path === '.git') return;
      if (this.status().state === 'syncing') this.editedDuringRun.add(path);
      else this.noteEdit();
    };
    this.offs.push(
      this.app.vault.on('create', (e) => onEdit(e.path)),
      this.app.vault.on('modify', (e) => onEdit(e.path)),
      this.app.vault.on('delete', (e) => onEdit(e.path)),
      this.app.vault.on('rename', (e) => onEdit(e.path)),
    );
    this.armTimers();
    if (cfg && this.triggers().onStart) this.startTimer = setTimeout(() => void this.run('start'), START_DELAY_MS);
    if (SHELL === 'capacitor') void this.listenAppState();
  }

  private noteEdit(): void {
    this.setStatus((s) => ({ ...s, pendingEdits: s.pendingEdits + 1 }));
    const idle = this.triggers().idleSeconds;
    clearTimeout(this.idleTimer);
    if (idle > 0) this.idleTimer = setTimeout(() => void this.run('idle'), idle * 1000);
  }

  private armTimers(): void {
    clearInterval(this.interval);
    const minutes = this.triggers().intervalMinutes;
    if (this.config() && minutes > 0) this.interval = setInterval(() => void this.run('interval'), minutes * 60_000);
  }

  private async listenAppState(): Promise<void> {
    if (SHELL !== 'capacitor') return;
    try {
      const { App } = await import('@capacitor/app');
      const handle = await App.addListener('appStateChange', ({ isActive }) => {
        if (!this.config() || !this.triggers().onResume) return;
        if (isActive) void this.run('resume');
        else void this.run('pause', { budgetMs: PAUSE_BUDGET_MS });
      });
      if (this.disposed) void handle.remove();
      else this.offs.push(() => void handle.remove());
    } catch (err) {
      console.warn('sync: app state events are unavailable', err);
    }
  }

  /** Saves new settings for this device and restarts the triggers. */
  async saveConfig(cfg: DeviceConfig): Promise<void> {
    const { writeSyncConfig } = await import('@/core/sync/engine');
    await writeSyncConfig(this.app.fs, cfg);
    this.setConfig(cfg);
    this.engine = null;
    this.setStatus((s) => ({ ...s, state: s.state === 'off' ? 'idle' : s.state }));
    this.armTimers();
  }

  async disconnect(): Promise<void> {
    const cfg = this.config();
    if (cfg) await (await this.credentials()).clear(cfg.credentialId).catch(() => {});
    await this.app.fs.remove('.git/tessera-sync/config.json').catch(() => {});
    this.setConfig(null);
    this.engine = null;
    clearInterval(this.interval);
    clearTimeout(this.idleTimer);
    this.setStatus({ state: 'off', pendingEdits: 0 });
  }

  /** An engine for `cfg` (defaults to the saved settings); built on demand. */
  async getEngine(cfg: DeviceConfig | null = this.config()): Promise<SyncEngine> {
    if (!cfg) throw new Error('Sync is not set up for this vault.');
    if (this.engine && this.engineFor === cfg) return this.engine;
    const [{ SyncEngine }, { loadGit }, { makeHttp, secretsFor }] = await Promise.all([import('@/core/sync/engine'), import('@/core/sync/gitApi'), import('./transport').then(({ makeHttp, secretsFor }) => ({ makeHttp, secretsFor }))]);
    const store = await this.credentials();
    const engine = new SyncEngine({
      git: await loadGit(),
      fs: this.app.fs,
      config: cfg,
      http: makeHttp(this.app.platform, cfg, store),
      secrets: await secretsFor(cfg, store),
      onProgress: (p) => this.setStatus((s) => (s.state === 'syncing' ? { ...s, progress: p } : s)),
      beforeApply: () => this.flushEditors(),
    });
    engine.onChanges = (events) => this.applyToVault(events);
    if (cfg === this.config()) {
      this.engine = engine;
      this.engineFor = cfg;
    }
    return engine;
  }

  /** Saves editors whose text differs from disk, so a sync never writes under unsaved typing. */
  private async flushEditors(): Promise<void> {
    for (const leaf of this.app.workspace.leaves()) {
      const ed = leaf.editor;
      if (!ed || !this.app.vault.exists(ed.path)) continue;
      try {
        // The open document merges disk text the watcher has not reported yet; a raw write would not.
        if (ed.save) {
          await ed.save();
          continue;
        }
        const text = ed.getValue();
        if ((await this.app.vault.read(ed.path)) !== text) await this.app.vault.modify(ed.path, text);
      } catch (err) {
        console.warn('sync: could not save an open note before syncing', err);
      }
    }
  }

  private applyToVault(events: FsEvent[]): void {
    this.app.vault.applyExternalChanges(events);
    // These vault events came from the sync itself, not from the user.
    for (const e of events) this.editedDuringRun.delete(e.path);
  }

  /** Runs a sync now. Errors land in the status, never as exceptions, except for `manual` runs. */
  async run(trigger: string, opts: { budgetMs?: number } = {}): Promise<SyncResult | null> {
    if (!this.config() || this.disposed) return null;
    clearTimeout(this.idleTimer);
    this.editedDuringRun.clear();
    this.setStatus((s) => ({ ...s, state: 'syncing', progress: { phase: 'preparing' }, error: undefined, needsAttention: false }));
    try {
      if (trigger !== 'pause') await this.flushEditors();
      // Saves made just above are committed by this run.
      this.editedDuringRun.clear();
      const engine = await this.getEngine();
      const result = await engine.sync({ trigger, budgetMs: opts.budgetMs });
      if (result.changedPaths.includes(`${CONFIG_DIR}/settings.json`)) await this.app.settings.load();
      const ab = await engine.aheadBehind().catch(() => ({ ahead: 0, behind: 0 }));
      for (const p of result.changedPaths) this.editedDuringRun.delete(p);
      const pending = this.editedDuringRun.size;
      this.setStatus({ state: 'idle', lastSync: Date.now(), lastResult: result, pendingEdits: pending, ...ab });
      if (pending) this.noteEdit();
      if (result.conflicts.length) {
        this.app.ui.notice(
          result.conflicts.length === 1
            ? `Sync kept both versions of "${result.conflicts[0].path}". The other version is in "${result.conflicts[0].copy}".`
            : `Sync kept both versions of ${result.conflicts.length} files. Look for files named "(conflict from ...)".`,
          { timeout: 12_000 },
        );
      }
      return result;
    } catch (err) {
      const e = err as Error & { kind?: string; retryable?: boolean };
      this.setStatus((s) => ({ ...s, state: 'error', progress: undefined, error: e.message, needsAttention: e.retryable === false }));
      if (trigger === 'manual') this.app.ui.notice(`Sync failed: ${e.message}`, { kind: 'error', timeout: 10_000 });
      return null;
    }
  }

  dispose(): void {
    this.disposed = true;
    clearInterval(this.interval);
    clearTimeout(this.idleTimer);
    clearTimeout(this.startTimer);
    this.offs.forEach((o) => o());
  }
}
