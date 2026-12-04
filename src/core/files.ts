import type { VaultEntry } from './vault';

export interface CreateNoteOptions {
  name?: string;
  folder?: string;
  /** Supplied content, including an empty string, skips automatic templates. */
  content?: string;
  sourcePath?: string | null;
  /** Creator properties override template properties with the same key. */
  properties?: Record<string, unknown>;
  /** A database view's template takes precedence over default rules. */
  template?: string;
}

/**
 * File operations that need more than the raw vault: link-aware rename, attachment placement,
 * note creation that follows the user's settings. Available as `app.files`.
 */
export interface FileManager {
  /**
   * Renames or moves a file or folder and rewrites every link that pointed at it (and, for a
   * moved note, its own relative links) when "always update links" is on.
   * Returns the number of files whose links were rewritten.
   */
  rename(path: string, newPath: string, opts?: { detachFolderNote?: boolean }): Promise<number>;
  /** Deletes using the configured trash mode, asking for confirmation when that setting is on. */
  delete(path: string): Promise<boolean>;
  /** Folder new notes go to, per settings, given the note the user is in. */
  newNoteFolder(sourcePath?: string | null): string;
  /** Creates "Untitled.md" (or `name`) in the configured location and returns it. */
  createNote(opts?: CreateNoteOptions): Promise<VaultEntry>;
  /** Where an attachment named `fileName` added to `sourcePath` should be saved, made unique. */
  attachmentPath(fileName: string, sourcePath: string): string;
  /** Saves pasted or dropped binary data as an attachment and returns its entry. */
  saveAttachment(fileName: string, data: Uint8Array, sourcePath: string, origin?: 'paste' | 'drop' | 'recording', folder?: string): Promise<VaultEntry>;
  /** Appends text to a note, creating it when missing. */
  append(path: string, text: string): Promise<void>;
  /** Updates frontmatter through a mutator, preserving the rest of the file. */
  processFrontmatter(path: string, fn: (frontmatter: Record<string, unknown>) => void): Promise<void>;
}
