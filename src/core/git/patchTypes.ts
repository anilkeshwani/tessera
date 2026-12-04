/**
 * Parsed form of unified diff text. `src/core/git/patch.ts` implements:
 *
 *   parsePatch(text: string): FileDiff[]
 *   buildHunkPatch(file: FileDiff, hunkIndex: number): string
 *   buildLinesPatch(file: FileDiff, hunkIndex: number, lineIndexes: number[], reverse: boolean): string
 *
 * The builders return a patch for `NativeGit.applyPatch`. `buildLinesPatch` takes indexes into
 * `hunk.lines` of the added and removed lines to apply; unselected additions are dropped and
 * unselected removals become context (the opposite when `reverse` is set, for unstaging).
 */

export type DiffLineKind = 'context' | 'add' | 'del';

export interface DiffLine {
  kind: DiffLineKind;
  /** Without the leading marker and without the line ending. */
  text: string;
  /** 1-based line numbers; null on the side where the line does not exist. */
  oldLine: number | null;
  newLine: number | null;
  /** True when the source has "\ No newline at end of file" after this line. */
  noNewline?: boolean;
}

export interface DiffHunk {
  /** The `@@ -a,b +c,d @@ section` line as printed. */
  header: string;
  /** The text after the second `@@`. */
  section: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLine[];
}

export type FileDiffStatus = 'modified' | 'added' | 'deleted' | 'renamed' | 'copied' | 'type-changed';

export interface FileDiff {
  /** Null for an added file. */
  oldPath: string | null;
  /** Null for a deleted file. */
  newPath: string | null;
  status: FileDiffStatus;
  binary: boolean;
  oldMode: string | null;
  newMode: string | null;
  /** Rename or copy similarity, 0 to 100. */
  similarity: number | null;
  /** The header lines before the first hunk, as printed, for rebuilding patches. */
  headerLines: string[];
  hunks: DiffHunk[];
  additions: number;
  deletions: number;
}
