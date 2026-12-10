/**
 * Storage contract every platform implements (memory, OPFS, Electron, Capacitor).
 * All paths are vault-relative and normalized (see core/path.ts).
 */
export interface FileStat {
  type: 'file' | 'folder';
  /** Bytes. 0 for folders. */
  size: number;
  /** Milliseconds since epoch. */
  mtime: number;
  ctime: number;
}

export interface DirEntry {
  path: string;
  stat: FileStat;
}

export type FsEvent =
  | { type: 'create' | 'modify'; path: string; stat: FileStat }
  | { type: 'delete'; path: string };

/**
 * What a writer believes is on the server: `hash` is the SHA-256 hex of the UTF-8 encoding of the text
 * it last read or wrote there, `absent` that no file exists. See `src/core/remote/writeExpect.ts`.
 */
export type WriteExpect = { hash: string } | { absent: true };

export interface WriteTextOptions {
  /**
   * Remote vaults only: the write fails with `ECONFLICT` unless the server still holds what the writer
   * expects (or already holds `data`). Other adapters ignore it.
   */
  expect?: WriteExpect;
  /** Local desktop vaults flush the data and its folder to disk before returning. */
  durable?: boolean;
}

export interface VaultFS {
  /** Adapter kind: "memory", "opfs", "electron", "remote" (a desktop vault on an SSH host) or "capacitor". */
  readonly kind: string;
  /** Display name of the vault, usually the folder name. */
  readonly name: string;
  /**
   * Every file and folder in the vault, recursively. Entries whose name starts with
   * a dot (".git", ".obsidian", ".tessera", ".trash") are skipped, with their subtrees.
   */
  listAll(): Promise<DirEntry[]>;
  /** Direct children of one folder, dot entries included. Used for config folders. */
  list(folder: string): Promise<DirEntry[]>;
  stat(path: string): Promise<FileStat | null>;
  readText(path: string): Promise<string>;
  /** Batch read for indexing. A missing or unreadable file yields null. */
  readTextMany(paths: string[]): Promise<(string | null)[]>;
  readBinary(path: string): Promise<Uint8Array>;
  /** Writes create missing parent folders. */
  writeText(path: string, data: string, opts?: WriteTextOptions): Promise<FileStat>;
  writeBinary(path: string, data: Uint8Array): Promise<FileStat>;
  /** Recursive; succeeds when the folder already exists. */
  mkdir(path: string): Promise<void>;
  /** Moves a file or folder. Fails when the destination exists. */
  rename(from: string, to: string): Promise<void>;
  /** Permanently deletes a file or a folder with its contents. */
  remove(path: string): Promise<void>;
  /** Tells a storage that resolves symlinks itself which folders and notes are locked (desktop). Resolves once it holds them. */
  setLockRoots?(locks: { kind: 'folder' | 'note'; root: string }[]): Promise<void>;
  /** Moves to the operating system trash, when the platform has one. */
  systemTrash?(path: string): Promise<void>;
  /** A URL an <img>, <audio>, <video> or <iframe> can load. May be a blob URL. */
  resourceUrl(path: string): Promise<string>;
  /** Reports changes made outside the app. Returns a stop function. */
  watch?(onEvents: (events: FsEvent[]) => void): () => void;
  /** True when `watch` also reports changes to `.tessera/keybindings.json`, which the vault itself ignores. */
  readonly watchesKeybindings?: boolean;
  /**
   * When `listAll` answered from a cached listing that is still being checked in the background:
   * resolves once the check finished and its changes went out through `watch` (true), or failed (false).
   * Null or absent when the listing needs no check.
   */
  listingSettled?(): Promise<boolean> | null;
  /** Absolute OS path of a vault file, where the platform has one (desktop only). */
  absolutePath?(path: string): string;
}
