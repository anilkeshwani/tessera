import type { VaultFS } from '@/core/fs/VaultFS';

export interface VaultInfo {
  id: string;
  name: string;
  /** Human-readable location: a folder path on desktop, `host:path` for a remote vault, "On this device" elsewhere. */
  location: string;
  locationIsPath?: boolean;
  /** True for a vault on an SSH host; its `location` is `host:path`. */
  remote?: boolean;
  /** Milliseconds since epoch, 0 when never opened. */
  lastOpened: number;
}

/**
 * Per-shell registry of vaults: where they live and how to open them. The start screen
 * and the vault switcher are built on this.
 */
export interface VaultHost {
  list(): Promise<VaultInfo[]>;
  open(id: string): Promise<VaultFS>;
  /** Creates an empty vault. On desktop this asks for a parent folder and may return null on cancel. */
  create(name: string): Promise<VaultInfo | null>;
  /** Registers an existing folder as a vault. Present only where the platform has a folder picker. */
  pickFolder?(): Promise<VaultInfo | null>;
  /** Checks and registers a folder on an SSH host as a vault. Desktop only; rejects like `TesseraNative.remote.add`. */
  addRemote?(host: string, path: string, name?: string, nodePath?: string): Promise<VaultInfo>;
  /** Creates a vault filled with sample notes that show the app's features. */
  createDemo(): Promise<VaultInfo>;
  /** Forgets a vault. `deleteFiles` also erases its contents, where the app owns the storage. */
  remove(id: string, deleteFiles?: boolean): Promise<void>;
  /** Id of the vault to reopen at launch, if any. */
  lastOpenedId(): Promise<string | null>;
}
