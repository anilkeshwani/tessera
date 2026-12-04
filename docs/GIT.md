# Native Git

## What it is and requirements

Native Git reviews and commits vault changes using your system `git` binary, in the macOS app only. Install Git with `xcode-select --install` or `brew install git`. Git uses your terminal credential helper and SSH agent.

Open a vault inside a repository or choose Initialize repository in Source control. Git actions cover the containing repository, including files outside the vault.

## Source control pane

Run “Git: Open source control” (`git:open`). The pane shows the branch, ahead/behind counts and groups for Merge changes, Staged changes and Changes. Partly staged files appear in both change groups. Click for a diff; double-click to open the note. Row buttons stage, unstage or discard. More actions switches list/tree views. A strip of the last 30 commits sits below the changes, each square shaded by how many files the commit changed (Mosaic colors it by folder); click a square to open that commit's diff. See [Skins](SKINS.md#commit-strip).

Enter a message and press Command+Enter to commit. With nothing staged, Commit offers to stage everything, including untracked files; accepting remembers that choice. Resolve conflicts, stage the files and choose Continue, or choose Abort.

## Branch menu in the status bar

The status bar shows the branch with a dot for uncommitted changes and ahead or behind counts, such as `main ● ↑1`. Click it, or focus it and press Enter, Space or the Up or Down arrow, to open the Git menu. Its tooltip says what the click does and gives the state in words, and a screen reader hears the branch, the number of changed files and the ahead and behind counts.

The menu offers:

- Open source control
- Open all changes, with the number of changed files in the label. It is disabled when nothing changed.
- Open changes of current note, enabled only when the active note has changes
- Open changes of last commit
- Show history
- Commit, Pull, Push, Sync and Switch branch. Pull and Push show how many commits are behind or ahead, and Push reads Publish branch for a branch without an upstream. While a merge, rebase, cherry-pick or revert waits, Continue and Abort appear as well.

Each item runs the palette command of the same name, so keyboard shortcuts you assign to those commands show in the menu. The refresh button next to the branch runs Sync.

## Changes of the open note

A note with uncommitted changes shows a Changes control at the right of its header row, before the action buttons. It shows the lines added and removed in the open editor when change markers are on (the editor already computes them; no extra Git process runs while you type). Click it to open that note's diff: the working tree against the index, or the index against HEAD when the note has only staged changes. A new note that Git does not track yet shows New instead.

The note's More options menu, the tab menu and the file explorer's context menu add Open changes for a file with changes and Show history for a file that exists in HEAD. Nothing appears when the vault is not in a Git repository.

## Diff view

Open a diff from the branch menu, by clicking a file in the source control pane, from the Changes control in a note header, from the Open changes item in a note's menus, from the palette (“Git: Open changes of current file”, “Git: Open staged changes”, “Git: Open all changes”, “Git: Open changes of last commit”) or by selecting a commit in history and choosing Open changes.

The tab title says what the diff shows: “Changes: Note”, “Staged: Note”, “All changes”, “abc1234: Note” or “abc1234: Subject” for a commit. A line above the diff names the two sides, the removed side with a minus sign and the added side with a plus sign (for example Index and Working tree), the scope and a Read only label where staging is not offered.

Choose Unified or Side by side in the toolbar; side by side always wraps text. F7 moves to the next change and Shift+F7 to the previous one while a diff tab has focus. The toolbar shows the position (“Change 2 of 5”), marks the current change in the line number column and wraps around at the ends. The buttons at the right of the toolbar run the same commands (“Git: Next change in diff” and “Git: Previous change in diff”), and you can rebind them.

A diff with no changes says why and where changes would come from. A binary file shows a Binary label and no line counts.

Working-tree diffs offer Stage hunk and Discard hunk in each hunk header. Staged diffs offer Unstage hunk. Click, drag or Shift-click the line-number gutter within one file, then choose Stage selected lines, Unstage selected lines or Discard. “Git: Open all changes” compares the working tree with `HEAD`, including staged and unstaged changes, and is read-only. Commit and stash diffs are also read-only. Binary content is omitted; a banner identifies truncated diffs.

## History

“Git: Show history” opens paged history with All branches enabled. Filter by message, author or tagged commits. “Git: Show history of current note” follows file renames. Filters hide the graph. Switch between compact and detailed rows.

Select a commit for its metadata and changed files. Open changes compares it with its first parent. Actions include cherry-pick, revert, checkout, branch creation and tag creation.

## Branches, tags, stashes, remotes and worktrees

Checkout lists local branches, remote branches and tags. Checking out a remote branch creates a tracking branch. Branch commands create, rename, delete, merge, rebase and publish branches; creation also checks out the branch.

Tags can be lightweight or annotated with a message. Tag deletion removes the local tag. Stashes can include untracked files; the stash list offers View changes, Apply, Pop and Drop. Remotes supports adding, removing, changing URLs and copying URLs.

Worktrees lists linked folders and adds one through a folder dialog using an existing or new branch. Remove deletes the folder and keeps the branch. Open as vault in new window appears for another worktree already registered as a vault.

## Editor gutter markers and blame

Markers default to on and compare editor text with the staged version. Click to inspect, stage when available or revert in the editor. “Git: Toggle change markers in the editor” controls markers. Blame defaults to off; “Git: Toggle blame for current note” shows the cursor line’s author, relative date and commit summary, or “Not committed yet”.

## Shell command equivalents

Palette names omit `Git:`. Parentheses contain command IDs.

| Shell command | Tessera command or UI |
| --- | --- |
| `git status` | Open source control (`git:open`) |
| `git add` | File’s Stage changes; Stage all changes (`git:stage-all`) for `git add -A` |
| `git commit` | Commit (`git:commit`) |
| `git checkout` | Checkout to... (`git:checkout`) |
| `git branch` | Checkout picker lists branches; Create branch... also checks out |
| `git remote` | Remotes... (`git:remotes`) |
| `git tag` | Tags... (`git:tags`) |
| `git describe --tags --always --dirty` | Copy describe (`git:copy-describe`); history header |
| `git diff -- <file>` | Open changes of current file (`git:open-changes`); click a file under Changes |
| `git diff --staged` | Open staged changes (`git:open-staged`) |
| `git diff HEAD` | Open all changes (`git:open-all-changes`); read-only |
| `git diff HEAD~1..HEAD` | Open changes of last commit (`git:open-last-commit`) |
| `git log` | Show history; turn All branches off |
| `git log --all` | Show history; All branches on |
| `git log --oneline` | History with compact rows and All branches off; select for hash |
| `git log --graph` | Unfiltered history graph; All branches off |
| `git show` | Select commit, then Open changes |
| `git show --name-status` | Commit details: Changed files |
| `git stash` | Stash (`git:stash`) |
| `git stash list` | Stashes... (`git:stash-list`) |
| `git cherry-pick` | Cherry-pick... (`git:cherry-pick`) |
| `git fetch` | Fetch (`git:fetch`) |
| `git pull` | Pull (`git:pull`) |
| `git pull --rebase` | Pull (rebase) (`git:pull-rebase`) |
| `git pull --all --prune` | Pull from all remotes and prune (`git:pull-all-prune`) |
| `git push` | Push (`git:push`); publishes if no upstream |
| `git push --force-with-lease` | Force push (with lease) (`git:force-push`) |
| `git worktree add` | Add worktree... (`git:worktree-add`) |
| `git worktree list` | Worktrees... (`git:worktrees`) |
| `git worktree remove` | Remove worktree... (`git:worktree-remove`) |
| `git worktree prune` | Prune worktrees (`git:worktree-prune`) |
| `git worktree repair` | Repair worktrees (`git:worktree-repair`) |

## Safety

Discarding, deleting branches or tags, dropping stashes, removing remotes or worktrees and aborting operations require confirmation. Force push requires confirmation and uses only `--force-with-lease`. Automatic reads disable repository-configured programs, including hooks, filters and diff drivers. Explicit write actions keep hooks and filters.

## Relation to Sync

Git Sync pulls, then pushes; without an upstream it publishes the branch. The separate Sync feature uses `isomorphic-git` and has its own connection settings and automatic triggers. Native Git adjusts index checks for repositories configured by Sync. Sync does not call the native Git coordination lock.
