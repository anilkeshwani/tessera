# Remote vaults

A remote vault is a vault folder on another machine that the desktop app opens over SSH. Electron main runs the user's own `ssh` binary, which starts a small Node server on the remote host; the two sides exchange framed messages over the SSH session's stdin and stdout. The editor, indexes and search stay on the laptop. The server reads, writes and watches files and runs Git, using the same modules Electron main uses for local vaults (`electron/fsOps.ts`, `electron/pathGuards.ts`, `electron/watcher.ts` and `electron/git/*`).

This document covers the transport layer in `electron/remote/` and the server in `server/`. The design proposal with its reasoning, `REMOTE_VAULTS_DESIGN.md`, is kept outside this repository.

## Requirements on the server

- SSH login that needs no prompt. `ssh` runs with `BatchMode=yes`, so keys must come from the agent, the keychain or an unencrypted key file. A host that needs a password or one-time code works once the user has logged in from a terminal with `ControlMaster auto` and `ControlPersist` set, because Tessera's `ssh` then reuses the master connection.
- The host key already in `known_hosts`. Tessera never changes `StrictHostKeyChecking`.
- Node 20 or newer, found in this order: the explicit path the user gave (`nodePath`), `$HOME/.local/share/mise/shims/node`, then `node` on the login shell's `PATH`. The first one whose major version is 20 or more wins.
- A POSIX `sh`, `head -c`, `mkdir`, `mv` and either `sha256sum` or `shasum -a 256`. `head -c` is outside POSIX but present in GNU coreutils, BusyBox and the BSDs.
- Git 2.31 or newer for Git features (`GitService` uses `rev-parse --path-format=absolute`). `GitService` checks the version once, when it finds Git. Without Git, or with a Git older than 2.31, file access still works, `repoInfo` reports `gitAvailable: false` (with `gitVersion` set for an old Git) and Git calls fail with `NO_GIT` and a message that names the required version.
- Any login shell: the bootstrap contains no `!`, so csh and tcsh pass it through (they expand history even inside single quotes), and it is one line because csh refuses newlines inside quotes.

## Installation and state

The client never copies files with `scp`. Each connection runs one `ssh` command whose remote command is a one-line `sh` bootstrap (`buildBootstrapScript` in `electron/remote/bootstrap.ts`). The bootstrap:

1. Resolves the state folder, `${XDG_STATE_HOME:-$HOME/.local/state}/tessera-server`.
2. Finds Node as described above. If none qualifies it prints `TESSERA-ERR node-missing` or `TESSERA-ERR node-too-old v18.19.1` and exits with status 3.
3. If `<state>/<sha256>/tessera-server.mjs` is missing, runs the install in a subshell with `umask 077`: `mkdir -m 700 -p` and `chmod 700` make the state folder private (also when it already existed with a wider mode), then it prints `TESSERA-NEED <sha256> <size>`, reads exactly `<size>` bytes from stdin into `<state>/.upload.<pid>`, checks the SHA-256 and renames the file into place. A wrong hash prints `TESSERA-ERR bad-hash <hash>`, deletes the temporary file and exits with status 4. The client sends the bundle for the first `NEED` only; a second `NEED` fails the start. The subshell keeps `umask 077` away from the server, which runs with the login umask, so the notes it creates get the modes the user expects.
4. Touches the version folder, prints `TESSERA-EXEC` and `exec`s Node on the bundle.

Shell startup files can print text before any of this: a banner, a line from an rc file, blank lines, color codes. Every bootstrap line starts with `TESSERA-` and is printed after a newline, and the client (`readPreamble`) skips other lines, up to 200 lines or 64 KiB. Past that bound the start fails with kind `protocol` and a message that quotes the first skipped lines. Frames start with the byte after the `TESSERA-EXEC` line's newline, so only text before that line is ever skipped. The client sends nothing on stdin until it has read either `NEED` or `EXEC`. Tests run the exact remote command under `sh`, `bash`, `zsh`, `csh` and `tcsh` as the login shell.

The bundle is `dist-electron/tessera-server.mjs`, built by `scripts/build_electron_main.mjs` with esbuild for `node20` as one ESM file (about 120 KB). `electron-builder.yml` lists it under `asarUnpack`, so in a packaged app it is a plain file at `app.asar.unpacked/dist-electron/tessera-server.mjs`; `defaultBundlePath(__dirname)` returns that path from Electron main. The client hashes the file at run time, so every build installs into its own folder and two app versions can share a host.

The server keeps nothing else: a log at `<state>/server.log` and the version folders. The log is opened for appending; when a line would take it past 1 MB the server reopens it for writing, which empties it, and appends from the start. At start-up it deletes version folders (names of 64 hex characters) whose modification time is more than 30 days old, never its own. In vault mode it also removes upload temporaries (`.<name>.tessera-tmp-<8 hex>`) older than one hour that a killed server left in non-hidden vault folders, once per session, never following symlinks and never touching other files.

The server is a child of the SSH session. It exits when stdin closes, on SIGHUP or SIGTERM, and after 120 s without any frame from the client. On exit it sends SIGTERM to running `git` children and SIGKILL after 5 s. There is no detached daemon, listening socket or port forward: the server holds no warm state worth keeping, because indexes live in the app, and detached servers are what leaves orphaned server processes behind in other remote-editing tools.

## Protocol

### Frames

```
u32  length of the rest of the frame, big-endian, at most 1 MiB + 64 KiB
u8   type
u8   flags: bit 0 = payload is raw-deflate compressed
u32  request or stream id
u32  header length
...  header: UTF-8 JSON
...  payload: the rest of the frame
```

A reader that sees a length above the limit, an unknown type, bad header JSON or a payload that inflates past the limit closes the connection. Payloads over 1 KiB are deflated when that makes them smaller, except for media and archive extensions (`isIncompressible`). Client request ids are odd and server ids even.

| Type | Name | Sent by | Header |
| --- | --- | --- | --- |
| 1 | request | client | `{ m, a? , j?, s? }` method, args, args-in-payload flag, streamed body size |
| 2 | response | server | `{ v?, j?, s? }` value, value-in-payload flag, stream follows |
| 3 | error | either | `{ code, message, data? }` |
| 4 | event | server | `{ v }`: `{ events }`, `{ git: "changed" }`, `{ watch }` or `{ resync: true }` (an event was dropped; the client lists the vault again, as after a reconnect) |
| 5 | stream chunk | either | none; an empty payload ends the stream |
| 6 | cancel | client | none |
| 7 | credit | either | `{ n }` bytes consumed |
| 8 | ping | client | `{ hello }` first, then `{ t }` |
| 9 | pong | server | `{ t }` |

The first frame each way is a ping carrying a hello: `{ protocol, minProtocol, appVersion, bundleHash, features }`, plus `root` and `options` from the client and `mode`, the real `root` and `node` from the server. Versions are compatible when the ranges `minProtocol..protocol` overlap. A server that cannot open the root answers with an error frame and exits.

JSON values over 32 KiB travel in the payload. Request bodies over 1 MiB, response payloads over 1 MiB and replies a handler gives as an async iterable travel as streams of chunks of at most 256 KiB (the response header carries `s`). Events never stream: an event payload over 1 MiB is refused by `Peer.event()` with `EFBIG`, which the server logs, and the file monitor batches `events` messages by encoded size (256 KiB) as well as by count, so a normal batch stays far below the limit. Each stream starts with 1 MiB of credit and the receiver grants more as its consumer takes chunks. A sender keeps at most 8 MiB uncredited across all its streams, and data chunks also wait for the output pipe to drain, so control frames such as pings, credits and cancels never queue behind more than one chunk.

The client pings every 10 s and treats any frame from the server as proof of life; after 30 s of silence it closes the connection. A response, error or chunk the client did not ask for (a second response for one request, a chunk after the stream's end chunk, a response for an unknown id) is a protocol error and closes the connection; one late answer to a call the client itself gave up on is expected and ignored.

### Methods

| Method | Args | Result |
| --- | --- | --- |
| `server.info` | | `ServerInfo`: versions, mode, root, watch status |
| `host.listDirs` | `{ path }` absolute or `''` for home | `{ path, parent, dirs }`; browse mode only |
| `fs.listAll` | | `DirEntry[]` |
| `fs.list` | `{ path }` | `DirEntry[]` |
| `fs.stat` | `{ path }` | `FileStat` or null |
| `fs.readText` | `{ path }` | `{ stat }`, text in the payload |
| `fs.readTextMany` | `{ paths }` | `({ text, stat } \| null)[]` |
| `fs.readStream` | `{ path, start?, end? }` (`end` inclusive) | `{ size, mtime, stat, start, end }`, then a stream |
| `fs.write` | `{ path, ifMatch? }`, bytes in the payload; `ifMatch` is `{ mtime, size, hash? }`, `{ hash }` or `{ absent: true }` | `{ stat, hash }` |
| `fs.mkdir`, `fs.remove` | `{ path }` | |
| `fs.rename` | `{ from, to }` | |
| `fs.rescan` | | resolves after a full scan's events were sent |
| `watch.start`, `watch.stop` | | watch status |
| `git.call` | `{ method, args }` | the `NativeGit` method's result; `worktreeAdd`, `worktreeRemove`, `worktreePrune` and `worktreeRepair` fail with `ENOTSUP` |
| `git.watch`, `git.unwatch` | | |

Read results carry the stat of the open file handle, taken before the read, so a cache keyed on the stat errs toward refetching.

Errors carry Node errno names (`ENOENT`, `EEXIST`, `EACCES`, `EINVAL`, `EISDIR`, `ENOTDIR`) and `ECONFLICT`, `ECANCELED`, `EDISCONNECTED`, `ETIMEDOUT`, `EPROTO`, `ENOSYS`, `EFBIG`, `ENOBUFS`, `ENOTSUP`, `EGIT` and `ENOVAULT`. An `EGIT` error's `data` is the `GitErrorInfo` the local Git path produces.

### Writes

`fs.write` goes through `writeChecked` in `electron/fsOps.ts` with `fsync`, `skipIfSame` and `hash` on. The bytes go to a temporary file in the target's folder first, hashed on the way, and then replace the target by rename. In every form of `ifMatch`, a target that already holds the new bytes succeeds without a write, which makes a retry after a lost reply safe. Otherwise:

- `{ mtime, size, hash? }`: a missing target fails with `ECONFLICT`. Equal mtime and size pass. Otherwise the server hashes the current bytes, and they pass when they hash to `ifMatch.hash` (the file was only touched); anything else fails with `ECONFLICT`.
- `{ hash }`: a missing target fails with `ECONFLICT`. The server always hashes the current bytes, whatever their stat, and they pass when they hash to `hash`. For a file that is not valid UTF-8 it also accepts the hash of the file's text as `fs.readText` decodes it, encoded back to UTF-8 (see below). Anything else fails with `ECONFLICT`.
- `{ absent: true }`: an exclusive create. Any existing target fails with `ECONFLICT`. The temporary file is hard-linked to the target's name, which fails atomically when a file appeared meanwhile; on a file system without hard links a stat and a rename stand in.

For the first two forms the stat is checked again just before the rename, but another process can still change the file in the gap between that check and the rename. Two edits of the same size within one mtime tick also pass the `{ mtime, size }` check unseen; the `{ hash }` check sees them.

A write keeps the target's permission bits, without setuid, setgid or sticky. A hard-linked file is saved by rename like any other, so a hard-linked note becomes an independent copy on its first save. A single-link file owned by another user is written in place, which keeps its owner but is not atomic.

### Watching

`watch.start` starts a `VaultMonitor` (`server/monitor.ts`): a snapshot of every path's type, mtime and size, seeded from `listAll`. A watcher is the fast path; a full scan every 30 s (`options.reconcileMs` in the hello), once whenever the watcher reports a problem, and on each `fs.rescan` catches what it dropped or could not watch. Both sources compare against the snapshot before emitting, so one change gives one event. A change enters the snapshot only after its event was sent, so a failed send is reported again by the next scan. At most one scan runs and one waits; a timer tick skips while a scan runs.

The watcher strategy is chosen by `options.watchStrategy` in the hello and defaults by platform:

- `recursive` (macOS) is `watchVault` in `electron/watcher.ts`, one recursive `fs.watch`, unchanged from the local vault.
- `folders` (Linux) never uses a recursive watch, because Node's recursive watch on Linux walks the tree synchronously, takes one inotify watch per file and hidden folder (`.git/objects`) and swallows `ENOSPC`. It opens one non-recursive `fs.watch` on the vault root and on every non-hidden folder found by the snapshot scan (plus `.tessera` for the keybindings file), adds watches for folders that appear (from events and from scans) and closes them when folders go away. A new folder's contents are read at once, because files made inside it before its watch existed raise no event. The cap is `options.maxWatches` (default 8,192) and at most half of `/proc/sys/fs/inotify/max_user_watches` when that file is readable. When the cap is reached, or a watch fails with `ENOSPC` or `EMFILE`, the status is `degraded` with the reason and the scans cover the unwatched folders; it returns to `ok` when every folder is watched again.

On `recursive`, a folder moved into the vault arrives as one event, so the monitor reads its contents at once, as `folders` does for a new folder.

With the watcher disabled, or when `fs.watch` fails on `recursive`, the status is `degraded` or `failed` with the reason and changes still arrive through the scans.

Git change events (`git.watch`) on the `folders` strategy do not watch `.git` recursively. `GitService` in `poll` mode watches the Git directory and `refs/heads` non-recursively and stats `HEAD`, `index`, `packed-refs`, `FETCH_HEAD` and `ORIG_HEAD` every 5 s (`options.gitPollMs`). The server also sends a debounced Git change after vault file events, since edits change `git status`.

## A missing vault folder

The vault folder itself can go away while a vault is registered or open: someone deletes or moves it, or its disk is not mounted. The server then answers, so this is a definite state and never a connection failure. Tessera reports it as its own state, keeps the copy on the user's computer and never makes the folder again.

### On the server

A watch on a folder says little when that folder is deleted or moved: on Linux the event carries the folder's own name and the watch stays open on the moved inode. The monitor therefore checks the vault folder itself every 2 s (`options.rootCheckMs`) and around every round of work, by `stat` and by device and inode. A scan, a batch of watch events and the reading of a new folder each check the folder again after their listing and stats and before they send anything, because paths stop resolving the moment the folder leaves and would otherwise be reported as deleted. Only `ENOENT` and `ENOTDIR` count as missing; any other error of the check is logged and changes nothing.

- When the folder is not there, the monitor closes its watches and sends the watch status `{ state: 'failed', missing: true, reason }`. It sends no delete events and keeps its snapshot.
- When the folder is back, or another folder has taken its path, the monitor makes its watches again, sends the status `ok` and scans. The scan reports the differences from the snapshot, so a folder that returns unchanged sends nothing and a different folder sends deletes and creates.
- Every request that fails while the folder is gone fails with `ENOVAULT`, whatever the operation reported. `fs.listAll`, `fs.list`, `fs.stat` and `fs.readTextMany` answer "nothing there" for a missing folder (an empty listing, a null), so the server checks the folder after each of them and fails the request the same way. After such a failure the monitor sends its status again, so the client's view follows the server's. No operation creates the vault folder: paths resolve through its `realpath`, which fails.

### In the app

`RemoteConnection.call` turns `ENOVAULT` into `EDISCONNECTED` and raises the `missing` watch status at once, so every caller takes its offline path: reads come from the cache, a cached note is never dropped for a read that failed, note saves go to the journal and settings writes queue. A start that fails because the folder is missing is a `RemoteStartError` of kind `vault` with `code` `ENOENT` or `ENOTDIR`, and it is not retried on a timer.

`RemoteVaults` (`electron/remote/manager.ts`) treats both cases as one state. `status()` reports `state: 'failed'` with the error kind `vault-missing`. A window that holds no listing of the vault yet is opening it, and its `listAll` rejects with the JSON `{ kind: 'vault-missing', message, offlineCopy }` until `allowOfflineCopy(id)` was called for the vault. Windows that already show the vault keep their copy. The choice lasts until the folder is back, the vault is removed or the app quits. When the `missing` status clears, the manager sends queued settings writes and lists the vault again, as after a reconnect, and the renderer replays its journal because the state is `connected` again.

The renderer (`src/features/remote/MissingFolderDialog.tsx`) shows this in two places:

- Opening such a vault shows the dialog "Folder not found" with **Open offline copy**, **Remove from list** and **Cancel**. Removing asks first when there is an offline copy, because removal deletes it with any unsaved changes. Without an offline copy only removal is offered.
- A vault that loses its folder while open gets the dialog at once, with **Keep working offline**, **Try again** and **Close vault**. The status bar item and its panel read "Folder missing". The dialog closes by itself when the folder is back, and a notice says so.

**Reconnect** in the status panel and returning to the window (at most every 10 s) look for the folder again: a failed start is retried, and a live server is asked for a scan and then for its status.

Known gaps:

- A disk that is unmounted and leaves an empty mount point looks like an emptied vault, because the folder is still there. The server then reports every file as deleted.
- `rm -rf` of the vault folder deletes the files before the folder, so files that went while the folder still existed are reported as deleted, which they are.
- When a different folder takes the path, the changes that waited on the user's computer are saved into it: queued settings writes are sent, and journaled notes that are not in it are created there.

## File name normalization

Every path on the wire is NFC, as the renderer normalizes it. macOS treats NFC and NFD spellings of a name as one file; Linux keeps them apart, so a file that came from an old Mac may be stored in NFD. `resolveReal` in `electron/fsOps.ts`, which every file operation uses, maps the NFC path to the name on disk:

- A path that exists with the exact bytes resolves as before, with no extra folder read.
- Otherwise the first missing segment, if it is not pure ASCII, triggers one read of its parent folder. Exactly one entry with the same NFC form supplies the real name. Two or more such entries fail with `ENOENT`. No match means the path is a create and keeps the requested NFC name.
- The parent folder is real-pathed and checked against the vault root before it is read, and an adopted name passes through the same realpath and dangling-symlink checks as any other, so the fallback cannot leave the vault or pass through a link the guards refuse. An entry whose leading dot differs from the request's is never adopted.
- Renaming an NFD file to its own NFC name is a no-op. Renaming it to a new name writes that name in NFC.

Listings (`list`, `listAll`) report each entry under its NFC path. When a folder holds two entries with the same NFC path, only the byte-exact NFC entry is listed (none if neither spelling is NFC), because the other spelling cannot be written as an NFC path. The server logs one line per session naming the folder, not the file. Such a duplicate is unreachable from the app until one of the files is renamed on the server.

The monitor keys its snapshot by NFC path and remembers the on-disk spelling where it differs, so watcher events, folder watches and scans agree: an unchanged NFD file produces no event on a scan, and a modify arrives once with the NFC path. Names that are pure ASCII skip the folder read, so a file named with a compatibility character that normalizes to ASCII (the Kelvin sign) is not found.

Git is not mapped. `GitService` passes the paths it is given to Git as literal pathspecs, and Git on Linux reports the bytes on disk. Paths that come from Git output (the source control list) round-trip. Paths that come from the editor in NFC (the gutter diff, blame, file history and a stage from the editor) do not match an NFD-named file, so those calls report no change or an error for it.

## Security model

The client treats the remote as untrusted.

- The server may only send responses, errors, stream chunks, credits, pongs and events. A request, cancel or ping frame from the server closes the connection, and the client ignores and logs events of unknown kinds. No message makes the client run a command, open a URL or touch a local path.
- Every collected response has a size limit chosen by the call: 4 MiB by default, 64 MiB for `fs.listAll`, `fs.list`, `fs.readText` and `fs.readTextMany`, 64 MiB for Git and 256 MiB for `readBinary`. The client holds at most 320 MiB in responses being collected at once, and releases what a collect holds when the connection closes. Going over either limit fails that one request with `EFBIG` or `ENOBUFS` and cancels its stream; the connection stays up. `readStream` is never collected. Files over 256 MiB are read with `readStream`, as the `vault://` handler does.
- A received stream that its consumer takes no chunk from for 60 s (`streamIdleMs`) is canceled and its iterator throws `ETIMEDOUT`, so an abandoned stream cannot hold its share of the 8 MiB in-flight cap. A call that streams its response has no call timeout; any other call fails with `ETIMEDOUT` after 120 s (`requestTimeoutMs`, or `timeoutMs` per call), and the client sends a cancel. Network Git calls (`fetch`, `pull`, `push`) wait 150 s, `fs.write` and `readBinary` 600 s, and `rescan` 120 s.
- The frame limit and inflate cap bound a single frame, and a peer that sends more than its credit or more than 8 MiB uncredited is disconnected.

The server confines the client to the vault root.

- Paths are relative to the root fixed in the hello. Absolute paths are refused, `resolveInside` rejects `..` escapes and NUL bytes, and `resolveReal` refuses symlinks that lead outside the root.
- `host.listDirs` works only in browse mode, before a root is set, and returns folder names only.
- Request bodies collected into memory are capped at 16 MiB and writes at 256 MiB; a write body streams to the temporary file.
- `git.call` accepts only `NativeGit` method names (not `onChange`). The worktree write methods (`worktreeAdd`, `worktreeRemove`, `worktreePrune`, `worktreeRepair`) are refused with `ENOTSUP`, because a path argument would create or delete a checkout anywhere the SSH user can write; the read-only `worktrees` list works.
- The server lists and opens only regular files and folders. A FIFO, socket or device in the vault is not listed, and a read refuses it with `EINVAL` before opening it, which would block. Temporary files for writes are created with the `wx` flag; a target name that would make the temporary name pass 255 bytes gets a short `.t.tessera-tmp-<8 hex>` name instead. A rename onto an existing name succeeds only when source and destination are the same file (same `dev` and `ino`, as in a case-only rename on a case-insensitive volume); otherwise it fails with `EEXIST`.

The server runs as the SSH user, so confinement guards against client bugs and hostile vault content, such as a symlink to `~/.ssh`, not against the user. The `ssh` command puts `--` before the host, the host must match `[A-Za-z0-9._@:[\]-]` and must not start with `-`, the node path must be absolute and match `[A-Za-z0-9._/+-]`, the hash must be 64 hex characters, and the vault root travels only in the hello, never in the command line.

## Saving and working offline

### What a write expects

Electron main (`electron/remote/manager.ts`) keeps, per window, the stat and hash of the text it last delivered to that window or wrote for it, and sends that record as `ifMatch` with each write from the window. Every read in the window moves the record forward, the indexers' batch reads included, so it cannot vouch for the text one writer merged: a server change read by an indexer between the editor's pre-write read and its write would pass. Writers that read before they write therefore pass `expect` with the write (`WriteTextOptions` in `src/core/fs/VaultFS.ts`, carried by `Vault.modify` and `Vault.create`): `{ hash }`, the SHA-256 hex of the UTF-8 encoding of the server text the writer last read or wrote, or `{ absent: true }` when that read found no file. `writeExpect` in `src/core/remote/writeExpect.ts` computes it with `crypto.subtle`. The editor, the journal replay, the canvas and the database controllers pass it. `Vault.process` passes the hash of its own read and, when the server refuses with `ECONFLICT`, reads and runs its transform again, at most three more times; that covers every `process` caller (property edits, task and checkbox toggles, link rewrites, appends). `process` does not go through an open editor; callers that must, such as attachment link rewrites and bulk edits, use the open document themselves. The bulk edit engine's writes and undo and the link conversion command expect the text they read. `Vault.create` on a remote vault sends `{ absent: true }` unless the caller gives an `expect`, so a create never replaces a server file the local index does not know. Main checks its shape, sends it alone as `ifMatch` and never mixes it with the record; writes without it, from plugins and other callers, keep the record. Local vaults ignore `expect`.

The hash covers the exact string a read returned, never the editor buffer, which keeps lines as LF. The server decodes notes with Node's UTF-8 decoder, which keeps a byte order mark and CRLF line ends, so the string encodes back to the file's bytes. A file that is not valid UTF-8 decodes with U+FFFD in place of the bad bytes and no longer matches its own hash, so the server's `{ hash }` check also accepts the hash of the decoded text; such a note saves without a false conflict, and the save replaces the bad bytes, as a local save does. The text cache's hash is the SHA-256 of the UTF-8 encoded text, the same quantity, not the file's own hash.

### Saving a note

The editor saves a note of a remote vault the way it saves a local one, with three additions in `src/editor/doc/registry.ts`. Each write expects the server text the save just read and merged, or `absent` when that read found the note missing. When the server refuses a write with `ECONFLICT`, the editor reads the note again, merges the server text into the buffer with the same three-way merge it uses for an external change, and saves again, now expecting the text it just read. On overlapping edits the server's version becomes a conflict copy beside the note ("Note (conflict 2026-12-03 1405).md") and the buffer is saved. After three refused retries the note stays dirty, a notice says so, and the next edit or window focus tries again. A note deleted on the server is re-created from the buffer, with the notice the local path shows; a file created at its path meanwhile fails the `absent` write and is merged like any server change.

Conflict copies from the editor, the journal replay and the canvas are created with `{ absent: true }` (`createConflictCopy` in `src/core/remote/conflictCopy.ts`). The name comes from the local index, which can miss a file the server has, so a name the server refuses with `ECONFLICT` counts as taken and the next one ("Note (conflict 2026-12-03 1405) 2.md") is tried, up to 20 names. A conflict copy never replaces a file.

### The offline journal

A save that fails with `EDISCONNECTED` or `ETIMEDOUT` keeps the note dirty and writes its full text to an IndexedDB journal, database `tessera-pending:<vaultId>`, one record per path: `{ path, text, baseText, baseStat, sentText?, savedAt }`. `baseText` is the server text the edits start from; later saves replace `text` and keep it. The journal (`src/core/remote/pendingJournal.ts`) loads only for remote vaults. The status bar item counts journaled notes together with the settings writes main holds for the connection, and its panel lists the two counts on separate lines.

After a real network drop a save does not fail at once: its read or write hangs until the connection's 30 s liveness limit or the call timeout. The editor therefore also journals a note before the save fails, outside the save chain that the hung call holds:

- when the save starts while the connection state is not `connected`;
- when a save has run for 1 s (`SAVE_STALL_DELAY`), and again on each debounced save while it still hangs, so typing adds no IndexedDB write per keystroke;
- on every flush (`pagehide`, a hidden page, `beforeunload` and the main process's flush request) while the note is dirty. The flush then waits for the save at most 1 s more (`FLUSH_SAVE_WAIT`) and settles, so a hung save cannot hold a closing window. When the journal write fails, the flush waits for the save.

A record made while a write is in flight carries that write's text as `sentText`, because the write may still land; replay and an editor that adopts the record treat a server text equal to `sentText` as the base. A confirmed write deletes the record when the buffer is clean; when the user typed meanwhile, the record stays with the written text as its new base. Local vaults keep the old path: no journal, and a flush waits for the save.

Electron main (`electron/writeTracker.ts`) makes closing a window and quitting wait for the renderer's writes, as for a local vault, but waits at most 2 s (`REMOTE_WRITE_WAIT_MS`) in total for any one remote write, because such a write can hang for 30 s. The journal covers note text only: a canvas, database, binary or plugin write still running after 2 s can be lost when the app quits. Local writes get no such bound; the 5 s quit deadline covers every write.

When the connection state turns `connected`, and when a remote vault opens with records present, the journal replays. A note open in an editor saves through its own path; a note that opens later takes its record as a dirty buffer over `baseText`, even offline. For a closed note the journal reads the server text and writes the journal text when the server still has `baseText`, does nothing when it already has the journal text, and otherwise merges with `merge3`. Each write expects the server text that replay just read, so a change landing in between is merged on the next attempt. On overlapping edits the server file stays as it is and the journal text is saved as a conflict copy. A note missing on the server is re-created. A record is deleted only after its write succeeds; a disconnect during replay leaves it for the next one. An in-app rename moves the record.

### Canvases and databases

Canvases keep a failed save pending and retry when the connection returns. A server change found before a canvas write is kept as a conflict copy, because JSON is not merged. Database view edits stay queued while offline and are rebased after a conflict. Both expect the server text they read before writing. Neither is journaled, so their unsaved changes do not survive quitting the app while offline.

## Using `RemoteConnection`

```ts
import { RemoteConnection } from './remote/connection';
import { defaultBundlePath } from './remote/bootstrap';

const conn = new RemoteConnection({
  host: 'alice@bigbox',
  root: '/home/alice/notes',
  bundlePath: defaultBundlePath(__dirname),
  appVersion: app.getVersion(),
});
conn.onState((s) => updateStatusDot(s));
conn.onReconnected(() => resyncVault());
await conn.open(); // throws RemoteStartError { kind, message, stderr }

const stop = conn.onFsEvents((events) => applyEvents(events));
const { text } = await conn.readText('Inbox.md');
// Fails with ECONFLICT unless the server still holds the text just read.
await conn.write('Inbox.md', text + '\n- new item', { ifMatch: { hash: sha256(Buffer.from(text, 'utf8')) } });
const status = await conn.git('status');
```

Constructor options: `host`, `root` (null for browse mode), `bundlePath`, `appVersion`, and optionally `nodePath`, `sshPath`, `spawn` (replaces `ssh` in tests), `pingIntervalMs`, `deadAfterMs`, `backoffMs`, `connectTimeoutMs`, `stableAfterMs`, `requestTimeoutMs`, `streamIdleMs`, `session` (`{ reconcileMs, watcher, watchStrategy, maxWatches, gitPollMs }`) and `log`.

| Member | Purpose |
| --- | --- |
| `state` | `connecting`, `connected`, `offline` or `failed` |
| `lastError`, `serverHello`, `stderrLines()` | the last start error, the server's hello and the last 50 stderr lines (each cut at 4 KiB, 32 KiB in total) |
| `open()` | first connection; on failure the state is `failed`, the promise rejects with `RemoteStartError` and nothing retries on its own; a second call while connecting joins the first |
| `reconnectNow()` | retries at once when down, pings at once when up, does nothing while an attempt is running; call it on wake and network changes |
| `ping()` | milliseconds one ping took |
| `close()` | ends the session for good and ends every `ssh` it started, including one still connecting |
| `onState`, `onReconnected`, `onFsEvents`, `onGitChange`, `onWatchStatus` | subscriptions; each returns an unsubscribe function |
| `call(method, args, { payload, signal, timeoutMs, stream, maxBytes })` | any method |
| `serverInfo`, `listDirs`, `listAll`, `list`, `stat`, `readText`, `readTextMany`, `readBinary`, `readStream`, `write`, `mkdir`, `rename`, `remove`, `rescan` | typed helpers |
| `git(method, args, { signal })` | one `NativeGit` method without the vault id |

Electron main calls `reconnectNow()` on every connection after wake from sleep and when `net.isOnline()` turns true; it polls that every 5 s only while at least one remote vault has a connection (`electron/remote/onlinePoll.ts`). Calls made while not connected reject at once with `EDISCONNECTED`. After a lost connection the client stays `offline` and retries after 1, 2, 4, 8 and then every 15 s until `close()`. The backoff starts over only after a connection has stayed up for 30 s (`stableAfterMs`), so a server that dies right after its hello keeps backing off. `onReconnected` fires after a reconnect that follows a connection that had been up, never for the first `open()`, and also when the server reports `{ resync: true }`. Subscriptions made before `open()` start when it connects. A successful retry restarts the file and Git watches, waits until the server has seeded its snapshot, then fires `onReconnected`; the caller lists the vault again and replays pending writes with `ifMatch`. A Git subscription on a folder without a repository starts its watch after a later `init` or other Git call finds one. A server whose protocol range does not overlap the client's makes the client reinstall the bundle once and then fail with kind `protocol`.

Start errors have a `kind`: `auth`, `host-key`, `dns`, `timeout`, `refused`, `ssh-missing`, `node-missing`, `node-too-old`, `install`, `protocol`, `vault` or `unknown`, with ssh's stderr kept verbatim in `stderr`.

`sshConfigHosts(text)` in `electron/remote/sshConfig.ts` returns the `Host` aliases of an SSH config file's text for the host pick list, without patterns and without following `Include`.

Git calls take an `AbortSignal`. Cancelling sends SIGTERM to the `git` child the call started, which the server finds through the call's async context. A child that holds its pipes open, such as an `ssh` started by `git fetch`, can keep the repository's write queue busy until it exits.
