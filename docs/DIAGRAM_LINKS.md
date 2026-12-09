# Diagram links

Tessera indexes shape links in `.drawio`, `.dio` and `.drawio.xml` files. A shape can link to a vault file with a wikilink or a bare relative path. Links on hidden layers, in collapsed groups and on edge labels count. Tessera reads the link field of each shape. Exported SVG and PNG diagrams, wikilinks in labels and URLs do not contribute links.

## Where links appear

Each link records the page and cell it comes from. The metadata index lists the diagram as a source for resolved and unresolved links. The graph shows a diamond for each diagram and one edge per linked file. The "Diagrams" toggle is on by default.

The index reads saved files, so pending edits appear after saving. A diagram that exceeds the reader limits or cannot be parsed is marked as incomplete and contributes no links.

## Backlinks

A note's backlinks pane lists each diagram that cites it, with one row per citing shape: the page name and the shape's label, or "(unlabeled shape)". Clicking a row opens the diagram on that page and centers, selects and flashes the shape. Revealing a shape changes neither the file, its saved state nor its undo history, so it never expands a group or shows a layer: a shape inside a collapsed group reveals the group with the notice "Inside the collapsed group" and its name, a shape on a hidden layer opens the page with "On the hidden layer" and the layer name, and a shape that is gone opens the diagram with "The linked shape is no longer in this diagram".

## Rename and move

When `files.alwaysUpdateLinks` is on, renaming or moving a linked note updates its path in diagram links. Aliases, fragments and link style stay intact. Tessera replaces the affected attribute values and recompresses only the compressed pages that contain a change.

Tessera saves pending diagram edits before rewriting. If the file changes before the write, Tessera retries with the latest contents. The rename reports diagrams it cannot rewrite because of ambiguous IDs, parse errors, limits or repeated concurrent changes. Moving a diagram leaves its own relative links as written.

## Not covered

Wikilinks typed into label text, unlinked mentions, an outgoing links pane for a diagram, links from a note to one shape (`[[x.drawio#^id]]`) and the unresolved state of the link badge inside the editor.
