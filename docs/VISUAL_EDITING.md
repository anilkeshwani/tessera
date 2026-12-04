# Visual editing

Visual editing is a fourth mode of the Markdown editor. Choose **Visual** in the note header or status bar, run **Editor: use visual editing** or choose **Visual** under Settings, Editor, Default editing mode.

The CodeMirror text buffer holds the Markdown source. Mode changes only reconfigure extensions. Formatting commands apply changes at source offsets, and saving uses the existing document model. No renderer serializes the note back into Markdown.

## Writing and formatting

The selection toolbar offers bold, italic, strikethrough, highlight, inline code, links, heading levels, lists, quotes and callouts. Alt+F10 focuses the toolbar. Arrow keys move between its buttons, Tab reaches each control and Escape returns to the text.

Cmd+B and Cmd+I set a pending mark at an empty caret. Typing creates the marked span; another press before typing cancels the pending mark without changing the file. At the end of marked text, typing continues the mark. Right Arrow steps past its closing syntax. Deleting the last content character removes the surrounding syntax in the same undo action.

Markdown shortcuts hide their syntax when the parser recognizes a complete construct. Incomplete shortcuts remain text while they are being entered. Enter continues lists and exits empty items. Tab and Shift+Tab indent or outdent an item with its children. Backspace at a heading, quote or list content start removes the block prefix.

Cmd+Option+0 through 6 choose a paragraph or heading level. The slash menu uses the same editor commands. Find, replace, spellcheck and the existing link and tag completions remain part of CodeMirror.

## Links and clipboard

A plain link click opens its text and target popover while keeping the caret in the note. Typing closes the popover and edits the link text. Cmd+click follows the link. Cmd+K focuses the popover from visual text. The app's Cmd+K chords remain available outside visual text. Cmd+Option+K also opens the popover. Target suggestions use the search index; heading and block suggestions use the existing note completion source. Editing an unaliased wikilink creates an alias while preserving its target. Removing the inserted character restores the original unaliased form during the editing session.

Copy and cut provide HTML, plain displayed text and `text/markdown`. Rich text preserves formatting; the Markdown clipboard flavor contains the corresponding source. Clipboard conversion runs only when copying or cutting.

## Block editing

Tables use the shared table widget. Frontmatter uses the shared properties widget. Embedded notes use the existing embedded-note editor and inherit visual mode.

Code and display math have an edit button. Their popover edits the content between the existing fence lines. Apply changes only the differing text within the block, and Cancel leaves the source alone. Code blocks preserve their language identifier and fence spelling.

These constructs use **Edit as Markdown**:

- Callouts, including their type, title and body.
- Raw HTML blocks.
- Indented code blocks.
- Reference-link definitions and block comments.
- Text blocks containing multiline images, reference-style images or display math mixed with text.
- List items and quotes containing nested tables, code, math, HTML or callouts. The enclosing item or quote renders together and its source popover edits that block.
- Mermaid and other rendered code blocks expose their code through **Edit code**.

**Show Markdown for this line** opens only the current line in a source popover. Inline math can open its containing block by double-clicking. Unsupported inline HTML tags stay hidden; their contents remain text, and the line command exposes the tags for editing.

## Boundaries and cost

Visual mode shares the live-preview inline builder and incremental block field. Inline decorations cover the viewport. Caret checks inspect a bounded window around the caret and intersecting block ranges. Selection changes do not parse or render the whole document. The visual editing implementation, toolbar and popovers load through a dynamic import when visual mode opens.

Pending marks use one caret. Ranged formatting keeps multiple selections. The source popover edits one range and refuses to apply a draft if that source changed while the popover was open.

The table widget owns table-cell editing and serialization. Its behavior is outside the visual-mode implementation. Source editing inside an explicit popover is the escape hatch for constructs without a visual control.

Footnotes inside rendered fallback blocks use the block renderer's local numbering. Their copied definition text refreshes when that block renders again; editing a distant footnote body does not refresh an existing fallback widget.

