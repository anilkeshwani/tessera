import type { DirEntry, FileStat, FsEvent, WriteTextOptions } from '@/core/fs/VaultFS';
import type { EngineBudget, EngineInfo } from '@/features/readAloud/engines/types';
import type { NativeAgent } from './agentNative';
import type { NativeGit } from './gitNative';

/** A vault folder on this computer; `path` is absolute. */
export interface NativeLocalVault {
  id: string;
  name: string;
  path: string;
  remote?: undefined;
  lastOpened: number;
}

/** Where a remote vault lives: an SSH host, an absolute folder on it and optionally the node to run there. */
export interface NativeRemoteLocation {
  host: string;
  path: string;
  nodePath?: string;
}

/** A vault folder on another machine, opened over SSH. It has no local path. */
export interface NativeRemoteVault {
  id: string;
  name: string;
  path?: undefined;
  remote: NativeRemoteLocation;
  lastOpened: number;
}

/** Vault record kept by the Electron main process. */
export type NativeVault = NativeLocalVault | NativeRemoteVault;

export type RemoteConnectionState = 'connecting' | 'connected' | 'offline' | 'failed';

/** What the status dot and panel of a remote vault show. `pending` counts config writes waiting for the connection. */
export interface RemoteVaultStatus {
  state: RemoteConnectionState;
  pending: number;
  /** `kind` is a start error kind, or `vault-missing` when the server says the vault folder is not there. */
  error?: { kind: string; message: string };
  watch?: { state: string; reason?: string };
  server?: { node: string; git: string | null; version: string };
  roundTripMs?: number;
  /** With `vault-missing`: the user already chose to work on the offline copy, so nothing asks again. */
  offlineCopyChosen?: boolean;
  stderr: string[];
}

/** One folder of the remote folder browser. */
export interface RemoteDirListing {
  path: string;
  parent: string | null;
  dirs: string[];
}

export interface OpenUrlRequest {
  /** Name of the vault the main process picked for the link. */
  vault: string;
  /** Vault-relative file to open, for a link that named an absolute path. */
  file: string | null;
  /** The link as it arrived, for the window to parse and check. */
  url?: string;
  /** Clipboard text, read when a link with the `clipboard` parameter arrived. */
  clipboard?: string;
}

/** Whether macOS sends `obsidian://` links from other apps to Tessera. */
export interface ObsidianLinksState {
  /** False outside the packaged macOS app, where the scheme cannot be registered. */
  available: boolean;
  on: boolean;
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
    /** `opts.expect` is honored for remote vaults only (see `WriteTextOptions`). */
    writeText(id: string, path: string, data: string, opts?: WriteTextOptions & { plain?: 'decrypt' | 'outside' }): Promise<FileStat>;
    writeBinary(id: string, path: string, data: Uint8Array, opts?: { plain?: 'decrypt' | 'outside' }): Promise<FileStat>;
    mkdir(id: string, path: string): Promise<void>;
    rename(id: string, from: string, to: string): Promise<void>;
    remove(id: string, path: string): Promise<void>;
    /** Lock roots the main process treats as locked when a symlink leads into them (local vaults). */
    lockRoots(id: string, locks: { kind: 'folder' | 'note'; root: string }[]): Promise<void>;
    trash(id: string, path: string): Promise<void>;
    reveal(id: string, path: string): Promise<void>;
    watchStart(id: string): Promise<void>;
    watchStop(id: string): Promise<void>;
    /** Subscribes to batches from the watcher. Returns an unsubscribe function. */
    onEvents(cb: (vaultId: string, events: FsEvent[]) => void): () => void;
  };
  /** Native menu items arrive as command ids; see `MENU_COMMANDS` in electron/menu.ts. */
  onCommand(cb: (commandId: string) => void): () => void;
  /** `tessera://` and `obsidian://` links from other apps, delivered to the window that shows the vault. */
  onOpenUrl(cb: (req: OpenUrlRequest) => void): () => void;
  /** Links that arrived before this window listened. The first call also starts live delivery through `onOpenUrl`. */
  pendingUrls?(): Promise<OpenUrlRequest[]>;
  /** Says this window stopped listening, so later links wait for the next `pendingUrls` call. */
  stopUrls?(): Promise<void>;
  /** Reads, or with `on` changes, whether Tessera is the system's handler for `obsidian://` links. */
  obsidianLinks?(on?: boolean): Promise<ObsidianLinksState>;
  openExternal(url: string): Promise<void>;
  /** Prints an app-made HTML document of diagram pages to vector PDF in a hidden, script-free window. Paper size in inches. */
  printDiagramPdf?(html: string, opts: { width: number; height: number; background: boolean }): Promise<Uint8Array>;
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
    /** Whether the OS can encrypt a token: the Keychain on macOS, a keyring (libsecret, KWallet) on Linux. */
    secureStorage?(): Promise<boolean>;
    credentialsInfo(id: string): Promise<{ remoteUrl: string; username: string; encrypted: boolean } | null>;
    clearCredentials(id: string): Promise<void>;
    /** Only https requests to the smart-HTTP endpoints of the repository saved under `id`. */
    request(id: string, req: NativeSyncRequest): Promise<NativeSyncResponse>;
  };
  // --- end sync ---
  /** The system git binary, run by the main process; see electron/git.ts. */
  git?: NativeGit;
  /** Read aloud: model downloads and engines that run in the main process or a helper; see docs/READ_ALOUD.md. */
  readAloud?: NativeReadAloud;
  /** Remote vaults over SSH; see docs/REMOTE_VAULTS.md and electron/remote/manager.ts. */
  remote?: {
    /** `Host` aliases from `~/.ssh/config`; empty when the file is missing or unreadable. */
    hosts(): Promise<string[]>;
    /**
     * Folders in an absolute folder on the host, or in its home folder for ''. A failed start rejects
     * with an `Error` whose message holds the JSON `{ kind, message, stderr }`.
     */
    browse(host: string, path: string, nodePath?: string): Promise<RemoteDirListing>;
    /** Checks that the folder opens as a vault, then registers it. Rejects like `browse`. */
    add(host: string, path: string, name?: string, nodePath?: string): Promise<NativeRemoteVault>;
    status(id: string): Promise<RemoteVaultStatus>;
    /** Retries at once when down; pings at once when up. */
    reconnect(id: string): Promise<void>;
    /**
     * Lets this vault open from its offline copy while its folder is missing on the server. Without it,
     * opening such a vault rejects with the JSON `{ kind: 'vault-missing', message, offlineCopy }`.
     */
    allowOfflineCopy(id: string): Promise<void>;
    /** Asks the server for a full scan, whose changes arrive as ordinary file events. */
    rescan(id: string): Promise<void>;
    /** Status changes of the remote vaults this window uses. Returns an unsubscribe function. */
    onStatus(cb: (vaultId: string, status: RemoteVaultStatus) => void): () => void;
  };
  /** One login shell per window. `id` is chosen by the caller, so output of a replaced shell can be told apart. */
  /** The agent pane's CLI process and file checkpoints (macOS and Linux apps). See `agentNative.ts`. */
  agent?: NativeAgent;
  terminal?: {
    /** Starts the user's shell in the vault's folder, or in the home folder for a remote vault. Replaces a running one. */
    start(id: number, vaultId: string, cols: number, rows: number): Promise<void>;
    write(id: number, data: string): void;
    resize(id: number, cols: number, rows: number): void;
    /** Reports drawn characters; the shell pauses while too many are outstanding. */
    ack(id: number, chars: number): void;
    kill(id: number): void;
    onData(cb: (id: number, data: string) => void): () => void;
    onExit(cb: (id: number, exitCode: number) => void): () => void;
  };
  notifications?: {
    /** Shows a system notification. Resolves to false when the system cannot show one. */
    show(n: { id: string; title: string; body: string; actions?: { id: string; label: string }[] }): Promise<boolean>;
    /** Removes a shown notification. */
    close(id: string): Promise<void>;
    /** Called when the user clicks a notification (`action` undefined) or one of its action buttons (`action` is that action's id). */
    onAction(cb: (id: string, action?: string) => void): () => void;
  };
}

/** One engine's figures from "measure engines on this Mac". */
export interface NativeMeasurement {
  engineId: string;
  budget?: EngineBudget;
  error?: string;
}

export interface NativeReadAloudFiles {
  engineId: string;
  files: { name: string; bytes: number; present: boolean; partialBytes: number }[];
  complete: boolean;
  totalBytes: number;
  presentBytes: number;
}

export interface NativeReadAloudProgress {
  engineId: string;
  file: string;
  received: number;
  total: number;
  overallReceived: number;
  overallTotal: number;
}

/** Audio and timings of one synthesis request, or its end. Samples are mono Float32. */
export type NativeReadAloudEvent =
  | { type: 'audio'; samples: Float32Array; sampleRate: number }
  | { type: 'words'; words: { from: number; to: number; start: number; end: number }[] }
  | { type: 'done' }
  | { type: 'error'; message: string };

/** One voice lab folder: its layout check and the engines it offers. */
export interface NativeVoiceLab {
  folder: string;
  /** True when the folder has a lab layout. Engines may still be missing. */
  valid: boolean;
  problems: string[];
  /** The folder describes its engines in `engines.json`. */
  manifest: boolean;
  /** Ids of the engines this folder offers. */
  engines: string[];
}

export interface NativeVoiceLabStatus {
  /** The chosen folders, in the order they were added. */
  folders: string[];
  labs: NativeVoiceLab[];
  engines: Record<string, { available: boolean; bytes: number; problem?: string; folder?: string }>;
  /** Engines described by a lab's `engines.json`, which the built-in catalog does not know. */
  infos: EngineInfo[];
  /** Budgets measured on this Mac by "measure engines", by engine id; they replace the catalog's. */
  measured: Record<string, EngineBudget>;
}

/** Where a downloadable engine stands on this Mac. */
export interface NativeDownloadable {
  engineId: string;
  /** False when this Mac cannot run the engine. */
  supported: boolean;
  /** Whether something on this Mac can run the files. */
  runtime: boolean;
  /** Why the engine cannot be downloaded or run here. */
  reason?: string;
  complete: boolean;
  totalBytes: number;
  presentBytes: number;
  /** Bytes of files whose download stopped partway. */
  partialBytes?: number;
  /** A download of this engine is running. */
  downloading?: boolean;
  /** Where the files come from: one line per repository and revision. */
  sources: { name: string; url: string; revision: string; files: number; bytes: number }[];
  /** The page where the user accepts the model's terms; the download sends their saved Hugging Face token. */
  gated?: string;
}

/** Why a load failed, when a retry cannot help or something else must change first. */
export type NativeLoadFailure = 'no-lab' | 'keeps-stopping';

/** One engine the main process can run: a catalog id, or a lab engine's description. */
export type NativeEngineOffer = string | EngineInfo;

export interface NativeReadAloud {
  /** The engines this app can run in the main process or a helper: catalog ids and lab manifest engines. */
  engines(): Promise<NativeEngineOffer[]>;
  files(engineId: string): Promise<NativeReadAloudFiles>;
  /** The downloadable engines with their size, sources and state; empty when none can run here. */
  downloadable?(): Promise<NativeDownloadable[]>;
  /** Downloads the engine's declared files; the main process takes no URL from the renderer. */
  download(engineId: string, join?: boolean): Promise<void>;
  cancelDownload(engineId: string): Promise<void>;
  removeFiles(engineId: string): Promise<void>;
  /** The bytes of one downloaded, checksum-verified file of the engine, by its declared name. */
  modelFile(engineId: string, name: string): Promise<ArrayBuffer>;
  onProgress(cb: (p: NativeReadAloudProgress) => void): () => void;
  /**
   * Starts the engine, stopping any other one first. `voice` lets a helper warm up with the voice that
   * will read. Resolves `{ superseded: true }` when a later load replaced this one before it finished,
   * and `{ failed }` when the user must change something before a retry can work.
   */
  load(engineId: string, voice?: string): Promise<
    | { sampleRate: number; voices: { id: string; name: string; lang: string; description?: string }[]; superseded?: undefined; failed?: undefined }
    | { superseded: true; failed?: undefined }
    | { failed: NativeLoadFailure; message: string; superseded?: undefined }
  >;
  /** Stops the engine, or with `engineId` only when that engine is the one running. */
  unload(engineId?: string): Promise<void>;
  /** Starts a request; its events arrive through `onEvent` under `requestId`. */
  synthesize(requestId: string, engineId: string, text: string, voice: string, context?: { before?: string; after?: string }, attempt?: number): Promise<void>;
  /** The voice lab folders and which of their engines can run (desktop only). */
  voiceLab?(): Promise<NativeVoiceLabStatus>;
  /** Opens the native folder picker and adds the folder as a voice lab; returns the new status. */
  chooseVoiceLab?(): Promise<NativeVoiceLabStatus>;
  /** Forgets one voice lab folder, or all of them without `folder`. */
  clearVoiceLab?(folder?: string): Promise<NativeVoiceLabStatus>;
  /**
   * Runs each available lab engine on a fixed passage, idle and beside a synthetic load, and keeps
   * the figures. Stops the engine that is loaded first. Progress arrives through `onMeasure`.
   */
  measureEngines?(): Promise<NativeMeasurement[]>;
  onMeasure?(cb: (line: string) => void): () => void;
  /** Transcribes one chunk with the voice lab's Whisper, for the recognition check (desktop only). */
  check?(requestId: string, samples: Float32Array, sampleRate: number): Promise<{ text: string; seconds: number }>;
  /** Stops the recognition helper and frees its memory. */
  stopCheck?(): Promise<void>;
  cancel(requestId: string): void;
  onEvent(cb: (requestId: string, ev: NativeReadAloudEvent) => void): () => void;
  /** Adds "Read aloud" entries to the native context menu of note text in this window. */
  setContextMenu(on: boolean): void;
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
