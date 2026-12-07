import type { DirEntry, FileStat, FsEvent } from '@/core/fs/VaultFS';
import type { NativeGit } from './gitNative';

/** Vault record kept by the Electron main process. `path` is the absolute folder. */
export interface NativeVault {
  id: string;
  name: string;
  path: string;
  lastOpened: number;
}

export interface OpenUrlRequest {
  vault: string;
  file: string | null;
}

/**
 * The API the Electron preload exposes as `window.tesseraNative`. Every file call names the vault by
 * id; the main process maps ids to folders and refuses paths that leave them.
 */
export interface TesseraNative {
  readonly platform: string;
  vaults: {
    list(): Promise<NativeVault[]>;
    get(id: string): Promise<NativeVault | null>;
    /** Folder picker; registers the chosen folder. Null on cancel. */
    pick(): Promise<NativeVault | null>;
    /** Asks for a parent folder, creates `<parent>/<name>` and registers it. Null on cancel. */
    create(name: string): Promise<NativeVault | null>;
    /** Creates `Documents/Tessera/<name>` without a dialog (a numeric suffix keeps names unique). */
    createInDocuments(name: string): Promise<NativeVault>;
    remove(id: string, deleteFiles: boolean): Promise<void>;
    lastOpenedId(): Promise<string | null>;
    markOpened(id: string): Promise<void>;
    /** Opens the vault in a new window, or focuses the window that already shows it. */
    openInNewWindow(id: string): Promise<void>;
  };
  fs: {
    listAll(id: string): Promise<DirEntry[]>;
    list(id: string, folder: string): Promise<DirEntry[]>;
    stat(id: string, path: string): Promise<FileStat | null>;
    readText(id: string, path: string): Promise<string>;
    readTextMany(id: string, paths: string[]): Promise<(string | null)[]>;
    readBinary(id: string, path: string): Promise<Uint8Array>;
    writeText(id: string, path: string, data: string): Promise<FileStat>;
    writeBinary(id: string, path: string, data: Uint8Array): Promise<FileStat>;
    mkdir(id: string, path: string): Promise<void>;
    rename(id: string, from: string, to: string): Promise<void>;
    remove(id: string, path: string): Promise<void>;
    trash(id: string, path: string): Promise<void>;
    reveal(id: string, path: string): Promise<void>;
    watchStart(id: string): Promise<void>;
    watchStop(id: string): Promise<void>;
    /** Subscribes to batches from the watcher. Returns an unsubscribe function. */
    onEvents(cb: (vaultId: string, events: FsEvent[]) => void): () => void;
  };
  /** Native menu items arrive as command ids; see `MENU_COMMANDS` in electron/menu.ts. */
  onCommand(cb: (commandId: string) => void): () => void;
  /** `tessera://open?vault=&file=` links, delivered to the window that shows the vault. */
  onOpenUrl(cb: (req: OpenUrlRequest) => void): () => void;
  openExternal(url: string): Promise<void>;
  /** Registers work to finish before the window closes or the app quits (pending saves). The main process waits up to a few seconds. */
  onFlushRequest?(cb: () => Promise<void>): () => void;
  /**
   * Accelerators for the native menu, keyed by command id ("Shift+Cmd+P"). Null means the command has
   * no single-key binding (unbound, or a two-step chord). The main process rebuilds the menu from it.
   */
  setMenuKeymap?(keymap: Record<string, string | null>): void;
  /** Persists sidebar vibrancy and applies it to this window on macOS. Other platforms ignore it. */
  setVibrancy?(on: boolean): Promise<void>;
  setWindowAppearance?(theme: string, scheme: 'light' | 'dark' | 'system', remember?: boolean): Promise<void>;
  /**
   * Asks the renderer to collect garbage and return freed memory to the OS (`webFrame.clearCache`). In
   * measurements it shrank both the page's and the workers' heaps. Costly; call once after a burst such as indexing.
   */
  releaseMemory?(): void;
  // --- sync (git over HTTPS); see electron/net.ts ---
  /** Credentials stay in the main process (safeStorage); requests are authenticated there. */
  sync?: {
    /** Fails with "ENCRYPTION_UNAVAILABLE" when the OS has no secure storage and `allowPlaintext` is false. */
    setCredentials(id: string, remoteUrl: string, username: string, token: string, allowPlaintext: boolean): Promise<{ encrypted: boolean }>;
    credentialsInfo(id: string): Promise<{ remoteUrl: string; username: string; encrypted: boolean } | null>;
    clearCredentials(id: string): Promise<void>;
    /** Only https requests to the smart-HTTP endpoints of the repository saved under `id`. */
    request(id: string, req: NativeSyncRequest): Promise<NativeSyncResponse>;
  };
  // --- end sync ---
  /** The system git binary, run by the main process; see electron/git.ts. */
  git?: NativeGit;
}

export interface NativeSyncRequest {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: Uint8Array;
}

export interface NativeSyncResponse {
  url: string;
  statusCode: number;
  statusMessage: string;
  headers: Record<string, string>;
  body: Uint8Array;
}

declare global {
  interface Window {
    tesseraNative?: TesseraNative;
  }
}
