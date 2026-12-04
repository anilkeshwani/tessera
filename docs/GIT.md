# Native Git

## What it is and requirements

Native Git reviews and commits vault changes using your system `git` binary, in the macOS app only. Install Git with `xcode-select --install` or `brew install git`. Git uses your terminal credential helper and SSH agent.

Open a vault inside a repository or choose Initialize repository in Source control. Git actions cover the containing repository, including files outside the vault.

## Source control pane

Run “Git: Open source control” (`git:open`). The pane shows the branch, ahead/behind counts and groups for Merge changes, Staged changes and Changes. Partly staged files appear in both change groups. Click for a diff; double-click to open the note. Row buttons stage, unstage or discard. More actions switches list/tree views.

Enter a message and press Command+Enter to commit. With nothing staged, Commit offers to stage everything, including untracked files; accepting remembers that choice. Resolve conflicts, stage the files and choose Continue, or choose Abort.

## Diff view

Open a diff by clicking a file in the source control pane, running “Git: Open changes of current file”, “Git: Open staged changes”, “Git: Open all changes” or “Git: Open changes of last commit” from the palette or selecting a commit in history and choosing Open changes.

Choose Unified or Side by side; side by side always wraps text. F7 and Shift+F7 navigate changes.

Working-tree diffs offer Stage hunk and Discard hunk. Staged diffs offer Unstage hunk. Click, drag or Shift-click the line-number gutter within one file, then choose Stage selected lines, Unstage selected lines or Discard. “Git: Open all changes” compares the working tree with `HEAD`, including staged and unstaged changes, and is read-only. Commit and stash diffs are also read-only. Binary content is omitted; a banner identifies truncated diffs.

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
