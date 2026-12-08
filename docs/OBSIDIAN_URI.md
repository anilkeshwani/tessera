# Obsidian URI links

Tessera follows `obsidian://` links written in notes, so a vault moved from Obsidian keeps its app links working. The macOS app also follows `obsidian://` links that other apps open, such as the Obsidian Web Clipper, Shortcuts or a launcher, once the setting described under [Operating system links](#operating-system-links) is on. The same actions work with the `tessera://` scheme. The parser lives in `src/features/workflow/uri/parseUri.ts`, the handler in `src/features/workflow/uri/actions.ts` and the main-process routing in `electron/appLinks.ts`.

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
| `obsidian://new?...&prepend` | Inserts `content` at the top of the note when it exists, below its properties. |
| `obsidian://new?...&overwrite` | Replaces the note's content when it exists. |
| `obsidian://new?...&clipboard` | Uses the clipboard's text in place of `content`. Only a link from another app can ask for this; `content` is used when the clipboard is empty. |
| `obsidian://new?...&silent` | Creates or updates the note, after confirmation, without opening it. |
| `obsidian://search?vault=<name>&query=<text>` | Opens the search pane with the query. |
| `obsidian://daily?vault=<name>` | Opens today's daily note, creating it after confirmation when missing. |
| `obsidian://daily?...&content=<text>` | Adds the text to today's daily note, creating the note from its template first when missing. The text is appended unless the link says `prepend` or `overwrite`. `clipboard` and `silent` work as for `new`. |
| `obsidian://open?vault=<name>` | Brings the vault's window forward. Only from another app. |
| `obsidian:///<absolute path>` and `open` with an absolute `path` | Opens the note in the local vault whose folder contains the path. Only from another app. |

When `append` or `prepend` names a note that does not exist, the note is created. When a `new` or `daily` link sets several of the three, `append` wins, then `prepend`, then `overwrite`.

Flags such as `append` count as set when they are present with no value or with `1`, `true` or `yes`. Parameters use standard URL encoding; `+` decodes to a space.

## Vault matching

For a link in a note, the `vault` parameter must equal the open vault's name. A link for another vault shows a notice and does nothing. A link without `vault` acts on the open vault.

For a link from another app, the main process picks the vault and hands the link to that vault's window, opening the window when the vault has none:

- A `vault` parameter matches a vault by its Tessera id, then by its name, then by its name without regard to case. Obsidian's own 16-character vault ids are unknown to Tessera and match nothing.
- A link without `vault` goes to the vault of the window that had focus last. When that window is closed, or none has had focus yet, it goes to the vault opened last.
- An absolute path matches the innermost local vault whose folder contains it, without regard to case on macOS. When the link also names a vault, the path must be inside that vault.
- A link for a vault Tessera does not have shows a message and does nothing. It never falls back to another vault.
- A link for a remote vault that has no open window asks before it opens the vault, because opening connects to the vault's server.

## Safety

Links in a note are untrusted input. The parser rejects a link, and the app shows "This link is not supported.", when:

- the action is not one of the actions above;
- `file`, `path`, the shorthand path or the `new` target contains a `..` or `.` segment, starts with `/` or a drive letter, or contains a backslash or a control character;
- percent encoding is malformed.

A link clicked in a note runs `open` and `search` directly, and `daily` asks before it creates a missing daily note. A `new` link from a note always asks for confirmation, naming the operation (create, append to, prepend to or overwrite) and the note path, and it ignores `silent`. A link from the operating system asks the same way before it creates, appends to, prepends to or overwrites a note, and `silent` only skips opening the note afterwards, because any web page can send such a link once the browser's own prompt is accepted. The question names the operation, the note path, the vault and the number of characters, and says when the text comes from the clipboard. Its keyboard focus is on Cancel, so a key pressed as the window comes forward declines. While one such question is open, further links that write are refused with a notice. A `new` link whose path has a segment starting with a dot (`.obsidian`, `.tessera`, `.git`), or whose note name starts with a dot once it is cleaned, is refused. Declining leaves the vault unchanged.

`obsidian://` and `tessera://` links in notes never reach the operating system. Clicking one in reading view, live preview or a table cell hands it to the app. Other schemes keep the existing rule: only `http`, `https` and `mailto` leave the app.

In a note, absolute file system paths in `path`, which Obsidian accepts, are rejected because the renderer cannot check them against the vault root. From another app the main process resolves them, as described under [Vault matching](#vault-matching), and such a link only opens a note.

## Operating system links

The packaged macOS app declares the `tessera` and `obsidian` schemes (`electron-builder.yml`). macOS sends a scheme to one app. Tessera always takes `tessera://` links and follows every action in them, under the rules in [Safety](#safety).

For `obsidian://` links the setting "Open Obsidian links in Tessera" (Settings, Files, "Links from other apps") does two things. It records the choice in `link-settings.json` in the app's data folder, and it asks macOS to make Tessera the handler. Turning it off clears the choice and hands the links to another app that declares the scheme, which is Obsidian when it is installed. Tessera follows an `obsidian://` link only while the choice is on: when macOS sends one here without it, for example because no other app declares the scheme, Tessera shows a message that names the setting, does not follow the link and asks macOS to give the scheme to another app that declares it, so the next link reaches Obsidian again. When no other app declares the scheme, macOS keeps sending the links to Tessera, and each one gets the message. The toggle is on only when the choice is on and macOS reports Tessera as the handler, so it turns off by itself when another app takes the links back. The setting works only in the installed app; a development build cannot register a scheme.

`electron/main.ts` receives the link (`open-url`, or the arguments of a second launch), `electron/appLinks.ts` picks the vault as described under [Vault matching](#vault-matching), and the vault's window parses the link and runs it under the rules in [Safety](#safety). A link that arrives while a window is still loading waits in the main process until the window asks for its links, so a clip sent to a closed vault is not lost. At most 20 links wait per window, for at most 10 minutes, and a waiting link is dropped when the window shows another vault by then. When a link starts the app and the vault opened last is remote, the app opens the start screen in its place, so the link cannot connect to a server without the question above.

For a link with the `clipboard` parameter, the main process reads the clipboard's plain text when the link arrives and passes it to the window. It reads the clipboard for `new` and `daily` links only. The text is written only after the confirmation.

### What the Obsidian Web Clipper sends

The Web Clipper copies the note to the clipboard and opens `obsidian://new` with `file`, `vault`, `clipboard`, a fallback `content`, one of `append`, `prepend` or `overwrite` when the template says so, and `silent` when its setting to open notes in the background is on. Clips to the daily note use `obsidian://daily` with the same parameters. All of these work. Set the vault name in the Web Clipper to the vault's name in Tessera.

### Not supported

Tessera ignores the `heading`, `spacing`, `paneType`, `x-success` and `x-error` parameters. The `unique` and `choose-vault` actions and Obsidian's vault ids show "This link is not supported." or the missing-vault message.
