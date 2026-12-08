# Real SSH tests for remote vaults

`remote_real_ssh.test.ts` runs the remote vault client against a real host: the system `ssh`, a real server and the installed server bundle. The unit tests under `tests/unit/` replace `ssh` with a local shell. The default `npx vitest run` never picks this folder up, because the root config only includes `tests/unit/**` and `src/**`.

## Run it

```sh
TESSERA_REAL_SSH_HOST=<ssh alias or user@host> \
TESSERA_REAL_SSH_ROOT=<absolute folder on the server that already holds a vault> \
TESSERA_REAL_SSH_LOCAL_COPY=<local folder with the same files> \
npx vitest run -c tests/real-ssh/vitest.real_ssh.config.ts
```

- `TESSERA_REAL_SSH_NODE` (optional): absolute path of Node 20 or newer on the server, passed as `nodePath`.
- `TESSERA_SERVER_BUNDLE` (optional): a built `tessera-server.mjs`. Without it the suite builds the server bundle into a temporary folder with the options of `scripts/build_electron_main.mjs`, with its own version string and therefore its own bundle hash. It never touches `dist-electron`.
- `TESSERA_REAL_SSH_LOCAL=1`: debug mode without a host. A local `sh` stands in for `ssh`, a temporary folder is the server root and a copy of it is the local copy. The three variables above are not needed. Tests that need a real network or a Linux server skip or adapt (see below).

`ssh` runs with `BatchMode=yes`, so the host must log in without a prompt. The server needs Node 20 or newer and Git 2.31 or newer. A full run takes about two minutes on a fast link (the idle test alone waits 45 s).

## What it writes and where

- Every file the suite creates lives in `TESSERA_REAL_SSH_ROOT/_real_ssh_test/`. The suite removes that folder through the product API at the end, checks it is gone, and never deletes the root itself. A folder left by an aborted run is removed at the start with `rm -rf` of that one checked path.
- Real mode removes `<state>/tessera-server/<bundle hash>` before the first connection, to measure an upload, and again at the end. With its own bundle hash this never affects a running Tessera app. With `TESSERA_SERVER_BUNDLE` it removes nothing.
- The suite touches two things outside the root. It reads `/etc/passwd` (hash only) to prove that symlink and path escapes leave it alone, and it keeps a text cache in a local temporary folder.
- Every server-side side effect of a test (changing a file behind the app's back, modes, `git`, `ln`, `pgrep`) goes through one helper, `server()`, which runs `ssh -o BatchMode=yes -- <host> <command>` in real mode.

## What it checks

1. First connection installs the bundle (state folder mode 0700, folder named by the bundle hash), Node 20 or newer, Git version.
2. A second connection does not upload.
3. A wrong node path, a host that does not resolve (real mode), a root that does not exist.
4. `listDirs` for the home folder and browsing down to the root.
5. `listAll` against the local copy (paths and sizes).
6. `readTextMany` and `readText` against the local files by SHA-256, stat equality.
7. `readBinary` of every non-Markdown file (up to 300 files or 256 MiB), ranged and cancelled `readStream`.
8. Names with spaces, an emoji, NFC and NFD accents (Linux only), 200 and 240 bytes, a leading dash with a single quote.
9. `ifMatch` in all its forms, conflicts, identical-byte no-ops.
10. File mode, login umask, symlinked and hard-linked notes.
11. `mkdir`, `rename`, case-only rename, `remove`.
12. Path escapes, including symlinks that point outside the root.
13. 1 MiB and 20 MiB round trips checked by SHA-256 on both sides, and a write cancelled midway.
14. 200 small writes with concurrency 16.
15. Watching: create, modify, delete, rename, new folders, a burst of 300 files, watch status, `rescan()`, event latency.
16. Git in a repository below the root: status, stage, commit, log, diff, branches, stash, a Git change event from a commit made on the server, refused worktree writes.
17. Killing the connection's `ssh` and a longer outage.
18. `RemoteVaults`: cache, offline reads, queued `.tessera/` writes, two windows (the vault root is `_real_ssh_test/mgr`).
19. Two connections to one root.
20. 45 s idle.
21. Ping median.
22. Cleanup, then a count of `tessera-server` processes of this bundle after `close()`. The count is only asserted to be 0 when it was 0 before the run.

The run ends with a timing table: cold and warm connect, ping, `listAll`, `readText`, `readTextMany`, 1 MiB and 20 MiB writes and reads, event latency.

## Local mode caveats

`fs.watch` fails with `EMFILE` inside the Claude Code sandbox; run outside it. Local mode on macOS skips the NFD name case and the `dns` test.
