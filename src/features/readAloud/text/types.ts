/**
 * Text preparation output. Every engine receives text built from these units, so an engine trial
 * compares voices and not preprocessing.
 */

/** Where a spoken unit came from. Cues are short phrases Tessera adds in place of skipped content. */
export type UnitKind =
  | 'title'
  | 'heading'
  | 'paragraph'
  | 'list-item'
  | 'quote'
  | 'callout-title'
  | 'table-row'
  | 'footnote'
  | 'cue';

/** One sentence (or one short block such as a heading) to speak, tied to its place in the Markdown source. */
export interface SpokenUnit {
  /** Position in the note's unit list. */
  index: number;
  /** Source range in the note text, `from` inclusive and `to` exclusive, trimmed to the sentence. */
  from: number;
  to: number;
  /** The sentence as reading view shows it: marks stripped, link text kept, whitespace collapsed. Used to find it in the rendered page. */
  display: string;
  /** The sentence to speak before number and abbreviation normalization: cues added, URLs shortened, emoji removed. */
  speech: string;
  kind: UnitKind;
  /** Units of one paragraph, list item, quote or table share a block number, so paragraph-sized chunks never cross blocks. */
  block: number;
  /** Silence after the unit, in milliseconds. */
  pauseAfter: number;
}

export type TableMode = 'auto' | 'rows' | 'skip';

export interface PrepOptions {
  /** Read the `title` property of the frontmatter before the body. The rest of the frontmatter is never read. */
  frontmatterTitle: boolean;
  /** Say "Section:" before each heading. */
  headingCue: boolean;
  /** `auto` reads small tables row by row (at most 8 body rows and 5 columns) and gives a cue for larger ones. */
  tables: TableMode;
  /** Read code blocks line by line instead of the cue "Code block, Python, 12 lines." */
  readCode: boolean;
  /** Read math source instead of the cue "equation". */
  readMath: boolean;
  /** Read footnote definitions where they appear. Footnote markers in the text are never read. */
  readFootnotes: boolean;
  /** Say "done" or "to do" before task list items. */
  taskCues: boolean;
  /** Drop share buttons, navigation lists and image credits left over from web clipping. */
  clipperCleanup: boolean;
}

export const DEFAULT_PREP: PrepOptions = {
  frontmatterTitle: false,
  headingCue: false,
  tables: 'auto',
  readCode: false,
  readMath: false,
  readFootnotes: false,
  taskCues: false,
  clipperCleanup: true,
};
