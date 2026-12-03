# Sync

Tessera syncs a vault between devices through a private git repository that you own. Each device keeps a full copy of the vault as plain Markdown files plus a `.git` folder, commits its own changes, merges the changes of the others and pushes the result. No Tessera server is involved: the only network peer is your git host (GitHub, GitLab, Gitea, Forgejo, a self-hosted server or anything else that speaks git's smart HTTP protocol).

The same engine runs on macOS (Electron), iOS and Android (Capacitor) and in the browser. It is [isomorphic-git](https://isomorphic-git.org) running against the vault's storage, so phones need no git installation.

## How a sync works

1. **Record local changes.** Tessera compares the vault with the git index. Files whose size and modification time match the index are not read again, so a check of a 10,000-note vault reads only the files that changed. Changed, new and deleted files become one commit named after the device, for example `iPhone: 3 files changed`.
2. **Fetch** the branch from the repository.
3. **Integrate.**
   - If only the remote moved, the vault fast-forwards: changed files are written, deleted files are removed and folders that became empty are removed.
   - If both sides moved, Tessera merges file by file against the last common version:
     - A file changed on one side only takes that side.
     - A Markdown or other text file changed on both sides is merged line by line. Edits to different parts of the note combine; edits to adjacent lines also combine.
     - If both sides changed the same lines, this device's text stays in the note and the other version is written next to it as `Note (conflict from iPhone 2026-12-03 1405).md`. Conflict markers (`<<<<<<<`) are never written into a note.
     - A binary file (image, PDF) changed on both sides keeps both files in the same way.
     - A file deleted on one side and edited on the other is kept with the edit.
     - A note renamed on one device and edited on the other ends up under the new name with the edit, as long as the rename did not also change the text.
   - The merge is built inside the repository first. Only then are files in the vault written, and each file is checked again just before it is replaced: if you saved new text in the meantime, that text is merged in or kept, never overwritten.
4. **Push.** If another device pushed in the meantime, Tessera fetches and integrates again, up to four times.

Only one sync runs at a time. A sync requested while one is running starts right after it. The step that writes files is recorded in `.git/tessera-sync/journal.json`; if the app is killed in the middle, the next sync finishes the update before doing anything else.

After a sync, the app updates its file list, search and open notes with the files that changed. If the vault's `.tessera/settings.json` changed, settings reload. Other configuration files (bookmarks, workspaces) take effect the next time the vault opens.

### What is synced

Everything in the vault folder except:

- the rules in your `.gitignore` files,
- `.tessera/workspace*.json` and `.obsidian/workspace*.json` (window layout, different on every device),
- `.trash/`, `.DS_Store`, `Thumbs.db`, iCloud placeholder files, Syncthing folders and the desktop app's temporary files,
- files larger than 100 MB (GitHub rejects them; they stay on the device where they were created).

The built-in rules live in `.git/info/exclude`, which belongs to the device and is not synced.

### When it syncs

| Trigger | Default | Setting |
| --- | --- | --- |
| "Sync: Sync now" command, the ribbon button or the status bar menu | Always available | |
| When the vault opens | On, after 3 seconds | When the vault opens |
| Timer | Every 10 minutes | Every so many minutes (0 is off) |
| After you stop editing | 60 seconds after the last change | After editing stops (0 is off) |
| Phone or tablet: returning to the app | On | When the app opens or closes |
| Phone or tablet: leaving the app | On: records your changes and tries to push them within about 4 seconds | Same setting |

The status bar shows the state: when the last sync finished, progress while syncing, how many commits wait to be sent, and errors. Click it to sync again, open the activity log or open settings.

## Setting up with a private GitHub repository

1. **Create the repository.** On github.com choose New repository, give it a name such as `notes`, select **Private** and do not add a README, license or `.gitignore`. An empty repository makes the first upload simplest.
2. **Create a fine-grained token limited to that repository.**
   1. Open Settings, Developer settings, Personal access tokens, Fine-grained tokens, and choose Generate new token.
   2. Name it after the device, for example `Tessera iPhone`. Pick an expiration date. A shorter expiry means a lost phone exposes less, at the cost of renewing it.
   3. Under Repository access choose **Only select repositories** and pick `notes`.
   4. Under Repository permissions set **Contents** to **Read and write**. Leave everything else at No access (Metadata read-only is added automatically).
   5. Generate the token and copy it. GitHub shows it once.
   Use one token per device, so you can revoke a single device later.
3. **Enable the feature.** In Tessera open Settings, Features and turn on Sync. A Sync tab appears in Settings.
4. **Connect the first device.** In the Sync tab choose Set up sync and fill in:
   - Repository address: `https://github.com/<you>/notes.git`
   - User name: your GitHub user name (GitHub accepts any non-empty value with a token)
   - Access token: the token from step 2
   - Branch: `main`
   - Device name, author name and email: the email is recorded in commits; `<id>+<you>@users.noreply.github.com` keeps your address private.

   Choose Test connection. On an empty repository Tessera reports "The repository is empty" and offers to upload this vault. Choose Connect and sync.
5. **Connect the other devices.** Create an empty vault on the phone, enable Sync and repeat step 4 with that device's token. Tessera sees that the repository has a branch and the vault is empty, and downloads the vault. If the new device already has notes, Tessera merges both sides: nothing is deleted, and a file that differs on both sides keeps this device's text with the repository's version beside it as a conflict copy.

GitLab and Gitea work the same way: use the HTTPS clone address and a project or personal access token with read and write access to the repository (GitLab: role Developer with `read_repository` and `write_repository`; Gitea: repository read and write).

### History download size

"History to download" limits how many commits the first sync of a device fetches. 0 fetches everything. A small number (for example 20) makes a phone's first download smaller for a vault with a long history. Later syncs fetch only new commits. If a merge needs older history, Tessera fetches more automatically, and if it still cannot find a common version it merges as if the files were new on both sides, which keeps both versions of any file that differs.

## Conflicts

A conflict copy is an ordinary file next to the note: `Folder/Note (conflict from Mac 2026-12-03 1405).md`. The name says which device wrote the other version and when the merge happened. The sync that created it shows a notice, and the activity log lists it. To resolve it, open both files, combine the text you want into the note and delete the copy. Deleting the copy syncs like any other delete.

## History

- **Note history.** "Sync: Show history of the current note" (also in the file menu) lists every synced version of the note with the device and time. Selecting a version shows its differences from the current text. Restore writes that version into the note; the current text remains in history, so a restore can be undone the same way. Copy puts the version on the clipboard.
- **Activity.** "Sync: Show activity" lists recent syncs on this device (what was sent and received, conflicts, errors) and recent commits from all devices.

The repository keeps every version, so you can also browse history on the git host's website or with any git client.

## Security

- **Token scope.** Use a fine-grained token limited to the one repository, with Contents read and write and nothing else. Revoke the device's token on the git host if a device is lost.
- **Where the token is stored.** The token is never written into the vault, the `.git` folder, git config, commit data or logs, and error messages are scrubbed of it.

  | Platform | Storage |
  | --- | --- |
  | macOS | Encrypted with Electron `safeStorage`, whose key is kept in the macOS Keychain, in the app's data folder (`sync-credentials.json`). The token stays in the app's main process: the window that shows your notes cannot read it back. |
  | iOS | Keychain, through the `capacitor-secure-storage-plugin` native plugin (accessible after first unlock). |
  | Android | Encrypted with a key held in the Android Keystore, through the same plugin. |
  | iOS or Android build without the plugin, and the browser | Local storage, **unencrypted**. Setup says so and asks for consent before saving. |

- **Where requests go.** Each platform sends requests only over HTTPS, only to the host of the configured repository and only to git's three smart-HTTP endpoints for that repository. On macOS the main process enforces this. On macOS, iOS and Android every redirect hop is checked against the same rules before the token is attached, so a redirect to another host, another repository on the same host or plain `http://` fails the sync. In the browser, redirects are refused outright because a page cannot see where a redirect leads; if your host or proxy redirects, enter the final address. Addresses with `http://`, SSH addresses and addresses with embedded credentials are refused.
- **What leaves the device.** Note contents, file names, folder structure, the device name, the author name and email you entered, and commit times, all sent to your git host. Nothing is sent anywhere else. In the browser, everything also passes through the CORS proxy you configured. **Whoever runs the proxy sees your token and every note**, so use only a proxy you run yourself.
- **Untrusted repository content.** Tessera refuses a remote that contains paths leaving the vault, entries inside a `.git` folder, absolute paths, control characters, symbolic links or submodules, and stops before changing any file. It also stops when two files differ only in letter case (macOS, iOS and Android shared storage cannot hold both), when a single change touches more than 100,000 files and when a file is larger than 100 MB.

## Limits

- **Large binaries.** Every version of every file is kept in `.git` on each device. Attachments that change often make the folder grow. Files over 100 MB are not synced. Git LFS is not supported.
- **Memory.** isomorphic-git holds pack files in memory while fetching and pushing. A first upload or download of a vault with several hundred megabytes of attachments may fail on a phone; sync a smaller vault first or add large folders to `.gitignore`.
- **First sync of a big vault.** The first commit hashes and compresses every file. In tests on a laptop, 10,000 small notes took about 6 seconds to commit, 1 second to push and 3 to 5 seconds to download into an empty vault (in-memory storage, `tests/unit/sync_benchmark.test.ts`); expect several times longer on a phone. After that, a sync with no changes rescans without reading notes.
- **Editors with unsaved text.** Before writing files, Tessera saves open editors whose text differs from the file. If you keep typing in a note while a sync writes an incoming change to that same note, the editor keeps your text and saves it over the merged file. Nothing is lost from history (the merged version is in the repository), but the incoming edit disappears from the note until you restore it from Note history.
- **Unicode file names.** A repository written by another git client with decomposed Unicode names (macOS git without `core.precomposeunicode`) shows those files as renamed after the first sync.
- **One branch.** Tessera syncs one branch and does not fetch tags. Do not rewrite the branch's history (force-push) from another client while devices are syncing.
- **Browser.** Browsers block direct requests to git hosts, so sync in the PWA works only through a CORS proxy you configure (for example a self-hosted `@isomorphic-git/cors-proxy`). Without one, sync is unavailable in the browser. The proxy operator sees the token and every note. The proxy address must be `https://`, and Tessera checks each repository address before handing it to the proxy.

## Alternatives without git

These keep one plain folder in sync without history or merging. They work, with caveats.

- **iCloud Drive (Mac and iPhone).** Put the vault folder in iCloud Drive on the Mac and open it in Tessera on the Mac. The iOS app cannot open a folder inside iCloud Drive in place: it reads vaults from `On My iPhone > Tessera`. To use iCloud you would copy the folder in and out with the Files app, which is not sync. iCloud may also keep files as placeholders until opened, and when two devices edit the same note it creates `Note 2.md` copies without telling you. There is no Android client.
- **Syncthing (Mac and Android).** Share the vault folder between the Mac and the phone with Syncthing (on Android use the Syncthing app with Tessera's shared-folder mode, see docs/INSTALL.md). Syncthing syncs directly between your devices, peer to peer. Both devices must be online at the same time, conflicting edits become `.sync-conflict-` files, and there is no official iOS client.
- **Any file sync tool on macOS.** Dropbox, Google Drive or a network folder work for the desktop app because it watches the folder. Mobile apps cannot open those folders in place.

Do not combine these with Tessera sync on the same vault: two sync systems writing the same files produce duplicate conflicts.

## Files

| Path | Purpose |
| --- | --- |
| `.git/` | The repository: history, index and refs. Per device; never synced as files. |
| `.git/tessera-sync/config.json` | This device's sync settings (address, branch, device name, triggers). No token. |
| `.git/tessera-sync/journal.json` | Present only while a sync writes files; used to resume after a crash. |
| `.git/tessera-sync/activity.json` | The last 200 syncs on this device. |
| `.git/info/exclude` | Built-in ignore rules. |
| `src/core/sync/` | The engine: fs adapter for isomorphic-git, tree diff, merge, diff3, path checks. |
| `src/features/sync/` | Settings, setup, history, triggers, transports and credential storage. |
| `electron/net.ts` | macOS: token storage and the restricted HTTPS channel. |
