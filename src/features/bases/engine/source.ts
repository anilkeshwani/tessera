/** What the engine needs from the vault. Implemented over `app.vault` and `app.metadata` in `../vaultSource.ts`. */
export interface FileRecord {
  path: string;
  /** File name with extension. */
  name: string;
  basename: string;
  folder: string;
  /** Lowercase, without the dot. */
  ext: string;
  size: number;
  /** Milliseconds since epoch. */
  ctime: number;
  mtime: number;
}

export interface RawLink {
  /** Target as written, without subpath. */
  path: string;
  subpath?: string;
  display?: string;
}

export interface BaseDataSource {
  files(): FileRecord[];
  record(path: string): FileRecord | undefined;
  frontmatter(path: string): Record<string, unknown> | undefined;
  /** Tags with a leading "#". */
  tags(path: string): string[];
  links(path: string): RawLink[];
  embeds(path: string): RawLink[];
  /** Vault paths of every file that the note links to or embeds. */
  linkTargets(path: string): Iterable<string>;
  backlinks(path: string): string[];
  /** Resolves a link target to a vault path, or null. */
  resolve(linktext: string, sourcePath: string): string | null;
  /** Inferred or configured property type ("date", "number", ...), when known. */
  propertyType?(name: string): string | undefined;
}
