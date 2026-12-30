# Sync follow-ups

Open changes to Sync, raised on 2026-12-30 after the first run on a real iPhone. Nothing here is implemented. `docs/SYNC.md` describes the behavior as it is.

## Sync less on its own by default

Sync commits and pushes in the background often, and the owner wants saving to be a deliberate act. The defaults are `DEFAULT_TRIGGERS` in `src/features/sync/controller.ts`: `{ onStart: true, intervalMinutes: 10, idleSeconds: 60, onResume: true }`.

Requested:

- Timer (`intervalMinutes`, every 10 minutes): off by default.
- Leaving the app, which commits and tries to push: off by default. `onResume` covers both returning to the app and leaving it, so this needs its own setting or a split of that one.
- After editing stops (`idleSeconds`, 60 seconds): off by default. The owner called 60 seconds "way too fast" and would drop the trigger.

To decide when this is picked up:

- Whether syncing when the vault opens and when the app returns to the foreground stay on. Both mostly fetch, but each also commits local changes first.
- Whether an automatic trigger may fetch and fast-forward without committing, so a device still receives changes while commits stay manual.
- Whether vaults that already have Sync set up keep their triggers or move to the new defaults.
- With commits manual, the status bar needs to show that changes are waiting to be saved, and "Sync: Sync now" needs to be easy to reach on a phone.

`docs/SYNC.md` ("When it syncs") and the website's sync page need the same change.

## A symbolic link in the repository stops every sync

A repository with a symbolic link cannot sync at all. The owner's vault has one at `AGENTS.md`, and the first sync on the iPhone stopped with: `The remote contains a symbolic link at "AGENTS.md", which Tessera cannot sync. Remove it from the repository.` Removing it is not acceptable, because other tools on the desktop rely on it.

The check is `checkRemoteChanges` in `src/core/sync/engine.ts`: any entry whose mode is not a regular file throws before a file is written. The storage layer (`src/core/sync/fsShim.ts`) cannot create links, and `core.symlinks` is false. The refusal exists so that a repository cannot make a device write through a link to a place outside the vault.

Proposed: carry links through without creating them.

- Fetch and merge leave a link's tree entry as it is on the remote. The device never writes a link or a file for it.
- Record local changes does not treat the missing path as a deletion, so a commit from the device keeps the link in the tree.
- If the device has a real file at that path, keep the file out of the commit and report it, so the link is never replaced.
- A link changed on the remote takes the remote's entry. The device has nothing to merge.
- Sync reports once, in the activity log, which links it skipped.
- Submodules (mode 160000) could get the same treatment or stay refused; decide separately.

This keeps the safety property, because no link is ever created or followed on the device. The cost is that the linked file is not readable on the phone.

An alternative is to write the link's target content as a regular file when the target is inside the vault. That makes the note readable on the phone, but a commit from the device would then replace the link with a copy unless the engine also remembers that the path is a link. It is more work and easier to get wrong.

Tests to add: a remote with a link syncs; a commit from the device keeps the link's entry; a link whose target leaves the vault is still never written.
