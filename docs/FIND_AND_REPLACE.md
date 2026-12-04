# Find and replace across notes

The search pane replaces text in every note a search finds. The preview lists each match struck through beside its replacement. Nothing changes until you replace a match, a note or everything listed.

## Opening it

- Click the replace button at the right of the search box, or
- run "Search: replace in all notes" from the command palette, or press `Cmd+Option+Shift+F` (`Ctrl+Alt+Shift+F` elsewhere). A selection in the editor becomes the query; a selection with spaces becomes a quoted phrase.

`Cmd+Shift+H`, the key other editors use for this, toggles highlight in Tessera (see decision D6 in `docs/KEYBOARD_SHORTCUTS.md`), so replace takes the alternative that decision names.

## What gets replaced

The query decides the matches, so the preview lists exactly what the replace changes.

- The query needs one target: a word, a "quoted phrase" or a `/regular expression/`. To replace several words as one, quote them. A query with two targets, `OR` or a target inside `line:`, `block:`, `section:` or `task:` shows why it cannot replace instead of a preview.
- Operators that choose notes work as in search: `path:`, `file:`, `tag:`, `[property]`, `[property:value]` and negated terms such as `-draft`.
- Words match as search matches them: ignoring case and accents, unless Match case or Match accents is on (or `match-case:` and `match-accents:` wrap the target). Quoted phrases keep their accents. A match must cover whole characters of the note: `ss` matches `ß`, but `s` alone does not match half of it, and `f` does not match inside the ligature `ﬃ`. Regular expressions run on the note text with the `m` flag and the `i` flag unless Match case is on.
- With a regular expression, the replacement takes `$1` to `$99`, `$<name>`, `$&` (the whole match), `` $` `` and `$'` (the text before and after it) and `$$` (a dollar sign), exactly as JavaScript's `String.replace` does. Words and phrases insert the replacement as typed.
- Preserve case (the "AB" button) makes the replacement follow the match: `OTTER` becomes `SEAL`, `Otter` becomes `Seal`, `otter` becomes `seal`. An all-capitals match needs two or more letters; otherwise only the first letter follows.

## What is left alone

Replace never changes property names in the frontmatter or its `---` lines. The YAML parser identifies key spans, including compact quoted flow mappings (`place: {"otter":1}`), nested mappings and explicit keys whose text starts on the line after `?`. Property values are replaced like other text.

Two options, both on by default, leave more alone. The preview says how many matches each one left out, with a link to include them.

- Skip code (the `<>` button): fenced code blocks (at any indent, in lists and quotes too, and unclosed fences to the end of the note) and inline code.
- Skip link targets (the link button): the target of wikilinks and embeds (the part before `|`, heading included), Markdown link destinations (including nested parentheses and angle-bracket destinations such as `[go](<foo)otter.md>)`), reference definitions (label and destination, including destinations on a continuation line) and every `[label]` that uses a defined label, `<autolinks>` and bare URLs. Link text and aliases are ordinary text. When you include link targets, those rows carry a link icon and the confirmation says how many links will point somewhere else.

Indented code blocks (four spaces, no fence) are not detected as code.

## The preview

Each note row shows the number of matches; each match row shows the source line with the match struck through and the replacement beside it. List, task, quote and heading markers at the start of the line are left out of the context, as in search results. Open notes are read from their editor, so unsaved edits are in the preview.

Offsets in the preview count line breaks as `\n`, as the editor does, whether the file on disk uses `\n` or `\r\n`. A replace maps them back onto the file's own bytes, so a `\r\n` note keeps its line endings, mixed ones included, and clicking a match selects exactly the matched text.

- Replace one match or one note with the button at the end of its row.
- Dismiss a match or a note to leave it out of this replace. "Restore all" brings dismissed matches back. A dismissed match follows its note when the note changes elsewhere; when an edit touches it, the note is held back with "Changed" until you include it again.
- "Replace all" asks first: "Replace 132 matches in 18 notes?", with what each match becomes.

Keys in the list: arrows move, `Enter` opens the match, `Shift+Enter` replaces the selected match or note, `Delete` dismisses it, `Escape` returns to the Replace field. In the Replace field, `Enter` or the down arrow moves into the list and `Cmd+Enter` runs Replace all. The context menu key or `Shift+F10` opens the row menu.

## Safety

- Every note is read again right before it is written. Each chosen match is carried through any change made since the preview and must still be a match at its new place, with the same text, under the same options. When one is not, the whole note is skipped and listed as changed since the preview. Matches that appeared after the preview are not replaced. Two chosen matches that would cover the same text are refused the same way, so a replacement is never written twice.
- A closed note is read, checked, read once more and written with nothing else running between the last read and the write. If it changed in between, it is skipped as changed; if it was renamed or deleted, it is skipped as missing and the old path is not recreated. The vault offers no compare-and-swap, so a change saved to disk during the write itself (one file system round trip) can still be overwritten.
- Closed notes are written through the vault, which writes a temporary file and renames it over the note on desktop. Notes that fail to write are listed and left as they were.
- Every chosen note gets an outcome: replaced, changed since the preview, renamed or deleted, failed to write, skipped as too slow (below), unchanged because its matches already read as their replacement or not reached because of Cancel.
- Open notes change through their editor, so the buffer and the file stay in step and `Cmd+Z` in that editor undoes the replace. After an asynchronous scan, replace checks that the document still belongs to the same path and vault entry. A renamed note is skipped. Each path is processed once, so closing a replaced note during the run preserves its undo entry.
- Replace all runs in batches of eight notes with a progress bar. Cancel or closing replace stops later batches; every note is either fully replaced or untouched. Completed changes remain available to Undo replace.
- "Undo replace" in the search pane (or "Search: undo last replace" in the palette) restores every note of the last replace, with the line endings it had. It keeps working until the next replace (a single match or note counts as one) or until the app closes. A note edited, renamed or deleted after the replace is not restored, and the message names it.
- The banner above the preview reports each replace and each undo, with "Undo replace" under its text. No notice repeats it while the pane shows; an undo run from the palette with the pane closed reports through a notice.

## Regular expressions and time

A regular expression can backtrack for a very long time on some text (`/x|(a+)+$/` on a long run of `a`). Replace scans regular expressions in a worker with a budget of one second per note, both for the preview and for the check right before writing. A note that runs over is left out and named in the "Left out" line or in the banner. A fresh worker scans the remaining notes. Cancel stops a scan at once. Closing replace cancels the run and permanently disposes its scanners.

If the replace worker fails to start, replace tries once more. A second failure shows that regular expression replace is unavailable. Reopening replace starts a fresh attempt. Words and phrases continue to work in short slices on the main thread.

Search evaluates regexes one line at a time, with a maximum of 2,048 UTF-16 code units per line and a 100 ms budget per file evaluation. These limits also cover regexes in file names, paths, tags and property values. A file that exceeds a limit is excluded from results and the replace preview. The search pane reports the count; "Show skipped notes" lists paths and reasons. Ordinary patterns keep their matches and original offsets. Patterns that require a match across line breaks do not find that match in search.

Search checks the clock before and after each regex execution. JavaScript cannot interrupt an execution already in progress, so an expression on a line below the length limit can still exceed the time budget before search regains control. Replace's separate worker can be terminated during an execution.

## Scale

Measured in Chromium on an Apple laptop with `tests/e2e/search_replace_perf.spec.ts`:

| Vault | Preview listed | Replace | Longest main thread stall |
| --- | --- | --- | --- |
| 2,000 notes, 5,000 matches | 0.9 s | 2.6 s | 25 ms |
| 10,000 notes, 50,000 matches | 2.5 s | stopped with Cancel | 47 ms |

The list is virtualized, so 50,000 matches render about 40 rows. Typing in the Replace field repaints the visible rows only.
