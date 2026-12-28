/** Character offsets into the file text plus the zero-based line of `start`. */
export interface Pos {
  start: number;
  end: number;
  line: number;
}

export interface LinkRef {
  /** Link target without subpath or alias, as written: "Folder/Note" or "Note". */
  path: string;
  /** "" or "#Heading", "#Heading#Sub" or "#^blockid". */
  subpath: string;
  /** Alias text when the link has one. */
  display?: string;
  /** Exact source text of the link, e.g. "[[Note#H|alias]]" or "[alias](Note.md)". */
  original: string;
  embed: boolean;
  /** True for Markdown-style links `[text](target)`, false for wikilinks. */
  markdown: boolean;
  pos: Pos;
  /** Set for links found in frontmatter values. `pos` then covers the whole frontmatter. */
  frontmatterKey?: string;
  /**
   * Link type, lowercased: the key of an inline field whose value is links (`supports:: [[Note]]`)
   * or the property holding a link (`supports: "[[Note]]"`). Absent for untyped links. `pos` and
   * `original` still cover only the link itself.
   */
  type?: string;
  diagram?: DiagramLinkLocation;
}

export interface DiagramLinkLocation {
  pageId: string | undefined;
  pageIndex: number;
  pageName: string;
  cellId: string;
  label: string;
}

export interface HeadingRef {
  heading: string;
  level: number;
  pos: Pos;
}

export interface TagRef {
  /** Includes the leading "#", original casing. */
  tag: string;
  pos: Pos;
}

export interface BlockRef {
  id: string;
  /** Range of the block the id is attached to. */
  pos: Pos;
}

export interface TaskRef {
  /** The character between the brackets: " " for open, "x" for done, anything else for custom. */
  status: string;
  text: string;
  pos: Pos;
  /** Zero-based line of the list item this task is nested under; absent at the top level of a list. */
  parent?: number;
}

export type SectionType =
  | 'yaml' | 'heading' | 'paragraph' | 'list' | 'code' | 'callout' | 'blockquote' | 'table'
  | 'math' | 'thematicBreak' | 'html' | 'footnoteDefinition' | 'comment';

export interface SectionRef {
  type: SectionType;
  pos: Pos;
  /** Block id attached to this section, without the caret. */
  id?: string;
}

export interface FootnoteRef {
  id: string;
  pos: Pos;
}

/** Everything the index knows about one parsed file. */
export interface FileCache {
  diagramIncomplete?: true;
  frontmatter?: Record<string, unknown>;
  frontmatterPos?: Pos;
  links: LinkRef[];
  embeds: LinkRef[];
  headings: HeadingRef[];
  /** Inline tags only. Frontmatter tags are in `frontmatter.tags`; use `allTags()` for both. */
  tags: TagRef[];
  blocks: Record<string, BlockRef>;
  tasks: TaskRef[];
  sections: SectionRef[];
  footnotes: FootnoteRef[];
  wordCount: number;
  charCount: number;
}

export type MetadataEvents = {
  /** One file was (re)indexed. */
  changed: [path: string, cache: FileCache];
  deleted: [path: string];
  failed: [];
  /** Link graph is up to date. Fires after the initial index and after each batch of changes. */
  resolved: [];
};

export interface Backlink {
  source: string;
  refs: LinkRef[];
}

export interface IndexProgress {
  done: number;
  total: number;
}

export interface MetadataCache {
  on<K extends keyof MetadataEvents>(name: K, fn: (...args: MetadataEvents[K]) => void): () => void;
  /** Resolves when the initial index is complete. */
  readonly ready: Promise<void>;
  /** True if the initial pass failed before ready could resolve. */
  readonly initialIndexFailed?: boolean;
  /** Starts indexing. `onProgress` reports the initial pass. */
  start(onProgress?: (p: IndexProgress) => void): Promise<void>;
  dispose(): void;

  getCache(path: string): FileCache | undefined;
  /** Indexed Markdown paths without decoding their caches. */
  indexedNotes?(): IterableIterator<string>;
  /** Distinct indexed notes and tags without materializing either list. */
  noteCounts?(): { notes: number; tags: number };
  /** Frontmatter tags plus inline tags, each with a leading "#", deduplicated. */
  allTags(path: string): string[];
  /** Frontmatter `aliases` as a string list. */
  aliases(path: string): string[];

  /**
   * Resolves a link target (no subpath) to a vault path, or null when unresolved.
   * Order: exact path, path with ".md", then shortest-path match on the file name,
   * preferring the candidate closest to `sourcePath`, then the same match on `aliases`
   * within the link's folder part. Files and aliases win over folders unless
   * the target ends in "/". Folder paths resolve from the in-memory vault tree.
   */
  resolve(linkpath: string, sourcePath: string): string | null;
  /** source -> target path -> number of links. Embeds count as links. */
  readonly resolvedLinks: ReadonlyMap<string, ReadonlyMap<string, number>>;
  /** source -> unresolved link target (as written, without subpath) -> count. */
  readonly unresolvedLinks: ReadonlyMap<string, ReadonlyMap<string, number>>;
  backlinks(path: string): Backlink[];
  /** Files that mention an unresolved target name. */
  backlinksToUnresolved(name: string): Backlink[];

  /** tag (lowercased, with "#") -> number of files using it. Nested tags also count toward each ancestor. */
  tagCounts(): Map<string, number>;
  /** Paths of files that have the tag or one of its nested children. */
  filesWithTag(tag: string): string[];
  /** Every property name used in frontmatter, with usage count and inferred type. */
  propertyNames(): Map<string, { count: number; type: PropertyType }>;
  /**
   * Nested property paths below the top level ("author.name", "items.0.title"; see
   * `propertyPath.ts` for escaping), with the number of files using each and the inferred type.
   * Lists of mappings report the paths of each item index. The map may be shared between calls,
   * so callers must not change it. Optional for older implementations.
   */
  propertyPaths?(): Map<string, { count: number; type: PropertyType }>;
  /** Distinct values used for one property (or nested path) across the vault, for autocomplete. */
  propertyValues(name: string): string[];

  /**
   * Builds link text pointing at `targetPath` from `sourcePath`, honoring the user's link
   * settings (wikilink or Markdown, shortest, relative or absolute path).
   */
  generateLink(targetPath: string, sourcePath: string, subpath?: string, alias?: string): string;
}

export type PropertyType = 'text' | 'multitext' | 'number' | 'checkbox' | 'date' | 'datetime' | 'tags' | 'aliases';
