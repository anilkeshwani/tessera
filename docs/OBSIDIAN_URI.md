# Obsidian URI links

Tessera follows `obsidian://` links written in notes, so a vault moved from Obsidian keeps its app links working. The same actions work with the `tessera://` scheme. The parser lives in `src/features/workflow/uri/parseUri.ts` and the handler in `src/features/workflow/uri/index.tsx`.

## Supported actions

| Link | What Tessera does |
| --- | --- |
| `obsidian://open?vault=<name>&file=<note>` | Opens the note. `file` is link text, so the `.md` extension is optional and the note is resolved like a wikilink. |
| `obsidian://open?vault=<name>&file=<note>%23<heading>` | Opens the note at the heading. `%23%5E<id>` (`#^id`) opens at a block. A raw `#heading` after the query is accepted too. |
| `obsidian://open?vault=<name>&path=<path>` | Opens the note at a vault-relative path. |
| `obsidian://vault/<name>/<path>` | Shorthand for `open` with `path`. |
| `obsidian://new?vault=<name>&name=<name>&content=<text>` | Creates a note in the folder for new notes and opens it. |
| `obsidian://new?vault=<name>&file=<folder>/<name>` | Creates the note at that vault path. |
| `obsidian://new?...&append` | Appends `content` to the note when it exists. |
| `obsidian://new?...&overwrite` | Replaces the note's content when it exists. |
| `obsidian://new?...&silent` | Creates or updates the note, after confirmation, without opening it. |
| `obsidian://search?vault=<name>&query=<text>` | Opens the search pane with the query. |
| `obsidian://daily?vault=<name>` | Opens today's daily note, creating it after confirmation when missing. |

Flags such as `append` count as set when they are present with no value or with `1`, `true` or `yes`. Parameters use standard URL encoding; `+` decodes to a space.

## Vault matching

The `vault` parameter must equal the open vault's name. A link for another vault shows a notice and does nothing. A link without `vault` acts on the open vault.

## Safety

Links in a note are untrusted input. The parser rejects a link, and the app shows "This link is not supported.", when:

- the action is not one of the actions above;
- `file`, `path`, the shorthand path or the `new` target contains a `..` or `.` segment, starts with `/` or a drive letter, or contains a backslash or a control character;
- percent encoding is malformed.

A link clicked in a note runs `open` and `search` directly, and `daily` asks before it creates a missing daily note. A `new` link from a note always asks for confirmation, naming the operation (create, append to or overwrite) and the note path, and it ignores `silent`. A link from the operating system asks the same way before it creates, appends to or overwrites a note, and `silent` only skips opening the note afterwards, because on mobile any web page can send such a link. A `new` link whose path has a segment starting with a dot (`.obsidian`, `.tessera`, `.git`) is refused. Declining leaves the vault unchanged.

`obsidian://` and `tessera://` links in notes never reach the operating system. Clicking one in reading view, live preview or a table cell hands it to the app. Other schemes keep the existing rule: only `http`, `https` and `mailto` leave the app.

Absolute file system paths in `path`, which Obsidian accepts, are rejected because the renderer cannot check them against the vault root.

## Operating system links

The packaged macOS app registers only the `tessera` scheme (`electron-builder.yml`), and `electron/main.ts` passes `tessera://open?vault=<id>&file=<path>` links to the window showing that vault. Tessera does not register `obsidian` with the operating system, so an installed Obsidian keeps receiving `obsidian://` links opened from other apps. A setting to claim the `obsidian` scheme is not built yet; it would need `app.setAsDefaultProtocolClient('obsidian')`, which only takes effect in the packaged app.
