# Canvas links

Links inside a canvas (`.canvas`, JSON Canvas format) count as links in the metadata index, so canvases take part in backlinks, unresolved links, the graph and rename updates.

## What counts as a link

- A text card's Markdown is parsed like a note: its wikilinks, Markdown links and embeds are links of the canvas.
- A file card is an embed of the file at its `file` path, with its `subpath` when it has one.
- Link cards (web URLs) and groups have no vault links.

## Where canvas links appear

- The backlinks pane of a note lists each canvas whose cards link to or embed it. A canvas row shows the link text, because canvas links have no position in the file text. Clicking it opens the canvas.
- `resolvedLinks` and `unresolvedLinks` carry the canvas as a source, so unresolved links from cards appear wherever unresolved links are listed.
- The graph draws canvases as nodes with edges to the notes their cards link to. The "Canvases" toggle in graph settings hides them; it is on unless turned off, so stored graph settings and presets keep canvases.

## Rename and move

When a note is renamed or moved and link updating is on (the same `files.alwaysUpdateLinks` setting notes use), Tessera rewrites the canvases that link to it:

- File card paths become the new vault path.
- Text card links get the new link text from the same rules notes use, keeping aliases, subpaths and link style.

The canvas is parsed, changed and written back as JSON with the indent it had (tabs, a number of spaces, or compact), keeping a trailing newline. A canvas that does not parse is left alone.

## Parsing and limits

The indexer worker parses canvases next to notes. A canvas larger than 4 MiB, or JSON that does not parse, is indexed with no links; at most 20,000 nodes are read. Canvas entries use the existing persisted cache record shape, so the cache version is unchanged.

## Not yet supported

- The backlinks context line does not show the card text, and clicking a canvas backlink does not select the card.
- The outgoing links pane for an open canvas is not covered.
- Links inside a canvas that is itself moved are not rewritten relative to its new folder.
