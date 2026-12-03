import type { DirEntry, FileStat, FsEvent } from '@/core/fs/VaultFS';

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
}

declare global {
  interface Window {
    tesseraNative?: TesseraNative;
  }
}
