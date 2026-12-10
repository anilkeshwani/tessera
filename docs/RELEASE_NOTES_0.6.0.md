# Tessera 0.6.0

Tessera 0.6.0 adds five features: tasks with repeats and reminders, a PDF reader with annotations, a diagram editor, read aloud and encrypted notes.

## Tasks, repeats and reminders

- Every Markdown checkbox is a task with a due date, priority, repeat rule and reminder, stored as fields on its own line.
- Tessera reads and writes the emoji field form and the inline `[key:: value]` form, and keeps whichever form a line already uses.
- Repeat rules such as "every 2 weeks on Monday" and "every month on the last Friday" work. Completing a repeating task writes the next one.
- Typing `@` on a task line enters a date in plain words. Live preview shows the fields as chips with a date picker.
- The Tasks pane groups and filters tasks and applies changes to several at once. A `tasks` code block runs a query inside a note.
- Reminders arrive as system notifications, and reminders missed while Tessera was closed show at the next launch.

See [TASKS.md](TASKS.md).

## PDF reader and annotations

- PDFs open in Tessera's own reader with text selection, find, an outline and page links.
- Text can be highlighted, underlined and struck through, a rectangle can mark a figure, and each annotation can carry a note.
- Annotations are saved in a Markdown note beside the PDF. The PDF file is never changed.
- Links can point at a page, a passage or an annotation, and `![[file.pdf#page=3]]` embeds a page in a note.
- A setting adds the text of PDFs to vault search. It is off until you turn it on.
- A link inside a PDF opens only when it is an `http`, `https` or `mailto` link.

See [PDF.md](PDF.md).

## Diagrams

- `.drawio` files open in a diagram editor with Tessera's toolbar, shape library, style panel, layers and pages. The draw.io 32.8.3 engine does the drawing in a sandboxed frame that has no network access.
- Diagrams embed in notes, export to SVG, PNG and PDF, and print on desktop.
- Two versions of a diagram can be compared shape by shape, side by side and in the Git compare view.
- Mermaid text converts to a diagram, and a page or selection copies as Mermaid.
- A shape can link to a note. The note lists the diagram among its backlinks, and following the backlink reveals the shape.
- "New diagram" is `Cmd+K N` (Windows and Linux: `Ctrl+K N`).

See [DIAGRAMS.md](DIAGRAMS.md) and [THIRD_PARTY_DIAGRAMS.md](THIRD_PARTY_DIAGRAMS.md).

## Read aloud

- Tessera reads a note, a section, a selection or the text from the cursor, and highlights the sentence being spoken. Play or pause is `Cmd+K A` (Windows and Linux: `Ctrl+K A`).
- Speed changes keep the pitch. Code blocks and hidden markup are skipped.
- Speech comes from the system voices. On macOS, neural voices can be tried from a "voice lab" folder that you supply; Tessera bundles no model and sends no text to the network.
- Each voice lab engine runs in a helper process inside a sandbox that denies network access and limits file reads to that engine's own folders.
- Engines are grouped by measured cost, and the heavy ones sit in a collapsed "Experimental, may stutter" group.

See [READ_ALOUD.md](READ_ALOUD.md).

## Encrypted notes and locked folders (experimental)

- A note can be protected with a password, and a folder can be locked so that everything in it is encrypted.
- Files are encrypted on disk in the standard `age` format, so the `age` command-line tool can decrypt them without Tessera.
- Setup shows a recovery key before anything is encrypted. A lost password cannot be recovered without it.
- Locks close after an idle period, when the computer sleeps and when Tessera quits. Encrypted notes are left out of the search index and every cache.
- Once a lock exists, Tessera refuses to write plain text inside it.
- Vaults on a remote host (SSH) and in the mobile app show locked items as locked and cannot create or open them.

Encryption is labeled experimental in the app. Keep a backup of anything you encrypt, and read the Limits section of [ENCRYPTION.md](ENCRYPTION.md) first. [ENCRYPTION_FORMAT.md](ENCRYPTION_FORMAT.md) documents the file format.

## Removed

- The "Vim key bindings" switch in Settings is gone. It never enabled Vim editing, and Vim key bindings are not planned. The Obsidian importer reports an enabled Vim setting as skipped.

## Known limits

- Reminders need Tessera to be running. There is no background service.
- PDFs have no free-hand drawing, and annotations are not written into the PDF file.
- In the web build, a diagram cannot be opened offline in a new session.
- The neural read aloud voices are a trial: they need a voice lab folder set up by hand, and their quality has not been rated.
- Encryption with two windows open on one vault, and Git sync into a locked folder, are covered by unit tests only.

## Install

```sh
curl -fsSL https://keshwani.io/projects/tessera/install.sh | sh
```

With Homebrew: `brew upgrade --cask tessera` if Homebrew installed your copy, or `brew install --cask anilkeshwani/tap/tessera`.

Each release includes `SHA256SUMS.txt` for the disk images and ZIP files.
