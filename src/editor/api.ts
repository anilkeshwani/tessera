import type { EditorView } from '@codemirror/view';

export interface EditorPosition {
  /** Zero-based line. */
  line: number;
  /** Zero-based column in UTF-16 code units. */
  ch: number;
}

/**
 * What commands and features may do to the Markdown editor of the active tab.
 * Implemented in src/editor on top of CodeMirror 6.
 */
export interface EditorHandle {
  /** Vault path of the file being edited. */
  readonly path: string;
  /** The underlying CodeMirror view, for advanced use. */
  readonly cm: EditorView;
  getValue(): string;
  setValue(text: string): void;
  getSelection(): string;
  replaceSelection(text: string): void;
  replaceRange(text: string, from: EditorPosition, to?: EditorPosition): void;
  getCursor(which?: 'from' | 'to' | 'head' | 'anchor'): EditorPosition;
  setCursor(pos: EditorPosition): void;
  setSelection(anchor: EditorPosition, head?: EditorPosition): void;
  getLine(line: number): string;
  lineCount(): number;
  posToOffset(pos: EditorPosition): number;
  offsetToPos(offset: number): EditorPosition;
  /** Scrolls a position into view, centered when `center` is true. */
  scrollIntoView(pos: EditorPosition, center?: boolean): void;
  focus(): void;
  hasFocus(): boolean;
  undo(): void;
  redo(): void;
  /** Saves unsaved edits through the open document, which merges any newer disk text first. */
  save?(): Promise<void>;
}

export type MarkdownMode = 'live' | 'source' | 'reading' | 'visual';

/** View state of a Markdown tab, stored in `ViewState.state`. */
export interface MarkdownViewState {
  mode?: MarkdownMode;
  /** One-shot navigation target applied when the view opens or receives this state. */
  line?: number;
  /** "#Heading" or "#^blockid" to scroll to and flash. */
  subpath?: string;
  /** Character range to select, e.g. a search hit. */
  select?: { from: number; to: number };
  scroll?: number;
  /** Zero-based source line at the top of reading view, so a reopened long note lands on it. */
  scrollLine?: number;
  cursor?: number;
}
