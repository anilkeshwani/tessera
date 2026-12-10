# Encrypted notes and locked folders

Tessera encrypts single notes and whole folders with a password. Encrypted files use the open age format, so they open without Tessera too. The file format, the key handling and the threat model are in [ENCRYPTION_FORMAT.md](ENCRYPTION_FORMAT.md).

Encryption is experimental. It is tested on local desktop vaults and in the browser. In a vault on a remote host (SSH) and in the mobile app, Tessera shows locked folders and notes as locked and refuses to unlock or create them, because the write checks are not proven there. Keep a backup of anything you encrypt, and read [Limits](#limits) first.

There is no password reset. Without the password or the recovery key, nobody can open the content, including you and the Tessera developers.

## Encrypt a note

Right-click a note in the file explorer and choose **Encrypt note…**, or run **Encryption: Encrypt this note** from the command palette.

1. Enter a password twice. A meter estimates its strength; below "strong" Tessera asks you to confirm. Four or more unrelated words make a strong password that is easy to type.
2. Add a hint if you like. The hint is stored unencrypted next to the note, so it must not give the password away. Tessera refuses a hint that contains the password.
3. Store the recovery key. Tessera shows it once and keeps no copy. Copy it, save it as a text file or print it, and tick "I stored the recovery key somewhere safe".
4. Tessera writes `Plans.md.age` beside `Plans.md`, checks that it decrypts to the same bytes, and then deletes `Plans.md` permanently. Open tabs move to the encrypted note.

The note keeps working as before: it edits in live preview, source and reading mode, links such as `[[Plans]]` reach it, and find and replace work inside it. Each save encrypts the whole note again.

To undo it, right-click the note and choose **Remove encryption…** or run **Encryption: Remove encryption from this note**. Tessera writes the plain note back, checks it and deletes the encrypted file.

## Lock a folder

Right-click a folder and choose **Lock folder…**, or run **Encryption: Lock a folder**. The steps are the same as for a note, and every file in the folder and its subfolders is encrypted, attachments included, with a progress bar and a **Stop** button. A stopped or interrupted run is safe: run the command again (or choose **Encrypt N unencrypted files** on the folder) and it continues where it stopped.

A file you paste or drop into an encrypted note is saved inside the note's locked folder and encrypted. A note encrypted on its own takes no attachments; move it into a locked folder first. A plain file that a sync tool or another app puts into a locked folder is marked with a warning sign in the file list, and **Encrypt now** in its menu encrypts it. Deleting such a plain file moves it to the trash like any other file.

In a vault on a remote host and in the mobile app, locked folders and notes show as locked and cannot be unlocked or created; open the vault from a local folder in the desktop app.

The setup step has one more choice, **Hide file names**. With it, files on disk get random names such as `k3x9….age` and the folder reveals only how many files it holds and their sizes. Tessera shows the real names while the folder is unlocked and "Locked file" while it is locked. With hidden names no subfolder exists on disk: locking removes the subfolders it emptied, and the file list shows each file with its subfolders as part of its name, such as "Trips / Lisbon". A new folder or a move inside the locked folder only changes those names. Removing the lock puts the subfolders back.

Inside an unlocked folder:

- **New encrypted note** on the folder's menu creates a note that is encrypted from its first byte.
- Anything Tessera writes into the folder is encrypted on the way in: a new note, a template, a daily note, a pasted or imported file, a plugin's file, a file or folder you move in. A moved file becomes an encrypted file at its new place and the original is deleted permanently.
- While the folder is locked, Tessera writes nothing into it and says so: unlock it first. Opening today's daily note finds the encrypted one.
- Encrypted files stay in their folder. To move one out, remove the lock first. Renaming keeps the `.age` ending even if you delete it from the name.
- Files that appear from outside Tessera (a sync, another app) stay as they are. The folder shows a warning badge, and **Encrypt N unencrypted files** on its menu encrypts them.

Locked folders cannot be nested, and a note inside a locked folder cannot have its own lock.

**Remove lock…** on the folder's menu decrypts every file and deletes the lock files.

## Unlock and lock

Open an encrypted note to see its unlock prompt, or run **Encryption: Unlock**. The prompt shows the hint and says that it is stored unencrypted. A wrong password says "Wrong password."; a damaged key file says that it is damaged, so you know which problem you have.

Everything locks again:

- after a set time without typing or clicking (**Settings → Encryption → Lock after inactivity**, 15 minutes by default),
- when the computer sleeps, or when the window stays hidden for that same time (**Lock when the computer sleeps**),
- when you run **Encryption: Lock all** or choose **Lock folder** or **Lock note**,
- when you close the vault or quit Tessera.

Open notes are saved before their lock locks, then show the unlock prompt again.

If the lock of a folder changed since this device last opened it, and you did not change it yourself on another device, someone with access to your vault folder may have replaced it with their own lock and a hint of their choosing, to read what you write next. The folder shows a warning badge. After you enter the password, Tessera explains this and writes nothing to the folder until you confirm that the keys are yours; **Cancel** locks it again.

## Passwords and the recovery key

**Encryption: Change password** asks for the current password (or the recovery key) every time, also while the folder is unlocked, and offers two ways:

- **Change password and re-encrypt** (the default) makes new keys and shows the new recovery key first. Nothing changes on disk until you confirm that you stored it; then Tessera writes the new keys and re-encrypts every file. The old password and the old recovery key stop opening anything saved from then on. Copies of earlier files in sync history or backups still open with them.
- **Change password only** is faster: files stay as they are, and an old copy of the key file still opens with the old password.

**Encryption: Make a new recovery key** asks for the password, shows a new recovery key and, once you confirm that you stored it, re-encrypts with the same password.

**Remove encryption** and **Remove lock** ask for the password too.

Tessera keeps a copy of the key file while it writes a new one, so a crash during a password change never leaves a folder that nothing opens. If a sync tool keeps two versions of the key file, Tessera uses the newer one and names the other so you can delete it.

If you forget the password, choose **Use the recovery key** on the unlock prompt and paste the key. Spaces in the key do not matter.

## Settings

**Settings → Encryption** holds:

- **Lock after inactivity**: 1, 5, 15 or 60 minutes, or never.
- **Lock when the computer sleeps**.
- **Hide file names in new locked folders**: the default for the setup step.
- The list of locked folders and notes with their state, file count, and buttons to lock, unlock and change the password.

## Embeds, links and search

- `![[Plans]]` shows the note while it is unlocked and a "Locked" placeholder while it is locked. Hover previews behave the same.
- Export to PDF, HTML export and printing are off for encrypted notes. Printing the window shows no encrypted note.
- Search never finds encrypted notes by their content.
- The metadata cache does not read encrypted notes, so their links, tags and headings do not appear in backlinks, the graph or the tag pane.
- The Git gutter does not compare encrypted notes with the repository.

## Opening files without Tessera

Every encrypted file is a standard age file whose first line is a small Tessera header. With [age](https://age-encryption.org) 1.3 or later and the recovery key:

```sh
printf '%s\n' 'AGE-SECRET-KEY-PQ-1…' > recovery.txt
age -d -i recovery.txt Plans.md.age | tail -n +2 > Plans.md
```

[ENCRYPTION_FORMAT.md](ENCRYPTION_FORMAT.md#decrypting-without-tessera) has the commands for the password, for Windows PowerShell and for restoring hidden names.

## Earlier copies

Encrypting a note does not reach copies made before: Git history, sync provider version history, backups such as Time Machine, and deleted disk blocks may still hold the plain text. The setup step says so. Tessera removes its own copies (see the next section) and cannot remove the others.

## Where decrypted text never goes

Decrypted text exists only in the open editor and in memory while Tessera encrypts or decrypts. Each store below has a test that fails if the plain text of an encrypted note, or a hidden name, appears in it. The browser tests live in `tests/e2e/encryption.spec.ts`. Before encrypting, the first of them checks that the disk scan, the browser storage scan and the metadata scan each find the plain text, so a clean result later means the text is gone.

| Store | What Tessera does | Test |
|---|---|---|
| The vault folder on disk | Only ciphertext; temporary files hold ciphertext too, and the plain original of a file Tessera encrypts is deleted permanently, never to a trash folder. A flagged plain file that you delete yourself goes to the trash like any other file | `encrypts a note, edits it, and keeps decrypted text out of every sink` (scans every file in browser storage); `locks a folder with hidden names; names and text never reach disk`; `encryption service › locks a folder: ciphertext replaces every note and no plaintext stays on disk` |
| Search index (IndexedDB `tessera-search:<vault>`) | Encrypted notes are not indexed by content; deleting the plain note rewrites the stored index at once | the two browser tests above; `search index persistence › rewrites the stored index soon after a single deletion` |
| Metadata cache (links, headings, tags, properties) | Encrypted notes are not parsed | `encrypts a note…` (finds a heading, tag, property and link in the cache first, then checks they are gone) |
| File recovery snapshots (IndexedDB `tessera-file-recovery:<vault>`) | Snapshots of a note are deleted when it is encrypted, and again two seconds later | `encrypts a note…` (checks the snapshot exists first, then that it is gone) |
| Remote vault cache and offline journal | The editor does not journal encrypted notes; the cache holds ciphertext | `encrypts a note…` (scans every IndexedDB database); `encrypted documents › never put decrypted text in the offline journal, even when a save fails` |
| Service worker cache | Caches only app files | `encrypts a note…` (scans Cache Storage) |
| localStorage and sessionStorage | Nothing from notes | `encrypts a note…` |
| Workspace layout, tab history, recent files | Paths only; under hidden names the random file names | `encrypts a note…` and `locks a folder with hidden names…` (scan the layout and recent files) |
| Crash and session restore | Restored encrypted tabs open locked | `a reload after the autosave keeps the edit and restores the encrypted tab locked` |
| Embeds and hover previews | A "Locked" placeholder while locked; static renders (export, publish) always show the placeholder | `encrypts a note…` (locks and checks the page text) |
| Export and print | Commands are unavailable for encrypted notes; print CSS hides them | `encrypts a note…` (checks the export commands) |
| Quick switcher | Names only | not tested separately: it reads file names |
| Anything written into a lock (new notes, templates, daily notes, paste, import, moves, plugins) | Encrypted on the way in, or refused while locked | `nothing unencrypted lands inside a lock › unlocked (visible names)`, `› unlocked (hidden names)` and `› locked: every entry point is refused…` in `tests/unit/encryption_guard.test.ts`; `a new note made in an unlocked folder is encrypted from its first byte` |
| Plugins | `vault.read` returns ciphertext; plugin writes go through the same rule | `what a plugin reaches › plugin vault reads return ciphertext…` |
| Git gutter and diffs | Not compared with the repository | not tested: Git runs only in Electron |
| Clipboard | Allowed: copying is the user's choice | none |
| Network | Encryption sends nothing anywhere | `encrypts a note…` (fails on any request that leaves the app) |

In memory, a few bookkeeping maps keep recently written paths (and so, briefly, plain names) until the next reload. They never reach disk.

## Performance

Measured in Chromium (Playwright, Apple silicon) by `tests/e2e/encryption_perf.spec.ts`:

| Measure | Result |
|---|---|
| Unlock (scrypt N = 2^18, 256 MiB) | 340 to 370 ms |
| Create a lock (new keys, one scrypt) | 373 ms |
| Encrypt 1 MiB / 10 MiB in the worker | 9 ms / 32 ms (about 315 MB/s for large files) |
| Decrypt 1 MiB / 10 MiB in the worker | 5 ms / 25 ms (about 400 MB/s) |
| Encrypt a 2 KiB note on save | 1.7 ms median, 4.1 ms 95th percentile |
| Lock a folder of 1,000 notes (2 KiB each) | 7.3 s, 7.3 ms per note; no main-thread task over 50 ms; **Stop** after 200 notes left 797 untouched, and running again finished them |
| Lock again (drop keys) | 4 ms |
| Typing in a 9 KB note, keystroke to next frame | plain 16.7 ms median, 16.8 ms 95th percentile; encrypted the same (one frame at 60 Hz) |

The encryption code loads only when a vault holds a lock or the user starts encrypting: the crypto worker is 60.6 KB gzipped and the in-page part 1.7 KB, with the feature's UI in its own lazy chunk. The startup chunk carries about 700 bytes (gzipped) for the feature's commands, explorer badges and locked embed placeholder.

Saves pause typing for less than a frame, because encrypting a note of a few kilobytes takes about 2 ms.

The age library and the encryption interface load only when a vault has encrypted files or you use an encryption command; the startup bundle carries only the command names, the view and the file explorer hook.

## Older Tessera versions

Tessera 0.5.0 and earlier open a vault that holds encrypted notes without changing them: they leave the `.age` files and the lock files as they are, show the encrypted files as files they cannot open, and index none of their text (`tests/e2e/encryption_vault_in_other_builds.spec.ts`, run against a 0.5.0 build). They do not know about locks, though: a note made in a locked folder with an older version is a plain file. A current Tessera marks it as unencrypted and offers to encrypt it.

## Limits

- Two windows on one vault share lock state, never keys. A lock made or removed in one window is known to the others before its first file is encrypted, and locking in one window locks the others after they save. Unlocking is per window: each asks for the password.
- When a note cannot be saved as its lock closes on its own (idle time, sleep, **Lock all**), Tessera writes your text as an encrypted copy named `<note> (conflict unsaved <date>)` beside it and then locks. Locking one item by hand stays open instead and tells you.
- After you copy the recovery key, Tessera empties the clipboard a minute later if it still holds the key. Some browsers do not let a page read the clipboard; there it is left alone.
- Encryption is experimental: the settings tab and the first setup dialog say so.
- Remote (SSH) and mobile vaults do not unlock or create locks.
- A plain file inside a locked folder that you edit stays plain until you choose **Encrypt now**.
- Files above 256 MB are not encrypted.
- Each save rewrites the whole note, so very large encrypted notes save more slowly than plain ones.
- If a reload or a crash happens in the same instant as typing, the last keystrokes can be lost, a little more often than for a plain note because the save also encrypts.
- Touch ID unlock is not available.
