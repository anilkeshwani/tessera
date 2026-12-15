---
name: release
description: Release a new Tessera version. Covers the release pull request, the version tag, the macOS build, the Homebrew cask, the local upgrade and the website. Use when asked to release, ship or publish a version, or to update Homebrew or the website for one.
---

# Release Tessera

A release publishes what is on `main`. Do the steps in order: each one needs the result of the one before. `X.Y.Z` is the new version and `A.B.C` the one before it.

Two commands are blocked for agents in auto mode: `gh pr merge` and the website deploy. Do not work around them. Give the user the exact command with a `!` prefix and stop. Continue once they have run it.

## Before starting

- `main` is up to date and holds every change the release should carry. List them with `git log --oneline vA.B.C..origin/main`.
- Choose the version. A release with only fixes bumps the patch number. Ask the user when unreleased commits add a feature and they have not named a version.
- `gh` and `git push` need credentials the command sandbox hides, so run them outside the sandbox.

## 1. Release pull request

On a branch `release-X.Y.Z` cut from `main`:

1. Write `docs/RELEASE_NOTES_X.Y.Z.md`. Follow the last release notes file: one sentence that says what the release does, sections by area, "Known limits" when there are any, then the "Install" section with a link to the previous notes. Describe every user-visible change since the last tag, and read each pull request's description for the facts. Leave out changes to tests and CI.
2. Run `npm version X.Y.Z --no-git-tag-version`. It changes `package.json` and `package-lock.json` and nothing else. The rule in `AGENTS.md` against editing `package.json` does not apply to this bump.
3. Check the notes: `uv run --script ~/.agents/skills/deslop/scripts/deslop_guard.py docs/RELEASE_NOTES_X.Y.Z.md`.
4. Commit as `Release X.Y.Z`, push and open a pull request titled `Release X.Y.Z`. Its body says that it sets the version and adds the notes, that it has no code changes, and that merging publishes nothing because the macOS build runs when the tag is pushed.

Ask the user to merge it: `! gh pr merge <number> --rebase --delete-branch`. Rebase keeps `main` linear.

## 2. Tag and build

```sh
git switch main && git pull --rebase origin main
grep '"version"' package.json        # must read X.Y.Z
git tag vX.Y.Z HEAD && git push origin vX.Y.Z
```

The tag is lightweight, as the earlier ones are. Pushing it starts the "macOS" workflow (`.github/workflows/macos.yml`), which builds the arm64 and x64 disk images and ZIP files, writes `SHA256SUMS.txt` and attaches all five files to a GitHub release. It takes about 5 minutes.

```sh
gh run list --workflow macos.yml --limit 1
gh run watch <run id> --exit-status
gh release view vX.Y.Z --json assets --jq '.assets[].name'
gh release edit vX.Y.Z --notes-file docs/RELEASE_NOTES_X.Y.Z.md
```

The workflow creates the release with generated notes, so the last command replaces them with the notes file.

## 3. Homebrew cask

The cask is `Casks/tessera.rb` in `anilkeshwani/homebrew-tap`. Edit a fresh clone in `$TMPDIR`, never Homebrew's own copy of the tap.

```sh
gh release download vX.Y.Z -p SHA256SUMS.txt -D "$TMPDIR/rel" --clobber
git clone git@github.com:anilkeshwani/homebrew-tap.git "$TMPDIR/homebrew-tap"
```

Set `version` to `X.Y.Z`, `sha256 arm:` to the checksum of `Tessera-X.Y.Z-arm64.dmg` and `intel:` to that of `Tessera-X.Y.Z-x64.dmg`. Use the disk image checksums, not the ZIP ones. Commit as `Update Tessera to X.Y.Z` and push to the tap's `main`. Earlier updates went there without a pull request.

## 4. Upgrade this Mac

```sh
brew update
brew upgrade --cask anilkeshwani/tap/tessera
brew list --cask --versions tessera
defaults read /Applications/Tessera.app/Contents/Info CFBundleShortVersionString
```

Both must read `X.Y.Z`. A copy of Tessera that is open keeps running the old version until it is quit and reopened. Do not quit the user's app; tell them to relaunch. Homebrew warns that the signer changed, because every build is ad-hoc signed.

To check the released app, run an Electron spec against it with a synthetic vault:

```sh
TESSERA_APP_BINARY=/Applications/Tessera.app/Contents/MacOS/Tessera \
  PLAYWRIGHT_BROWSERS_PATH=$PWD/.cache/ms-playwright \
  npx playwright test -c tests/e2e-electron/playwright.electron.config.ts <spec>
```

## 5. Website

The site is the `website` submodule (`anilkeshwani/tessera-docs`). Work on its `main` branch: the submodule is checked out detached, and the local `main` can be far behind, so run `git switch main && git pull --rebase origin main` first.

1. Replace `A.B.C` with `X.Y.Z` in `content/download.md`, `content/getting-started/install-macos.md` and `landing/index.html`, and in the first sentence of `content/index.md`. Leave the other pages: they name the version whose behavior they describe.
2. Add a `## X.Y.Z` entry at the top of `content/changelog.md`, in the style of the entries below it, ending with the "Release notes source" link.
3. Update any manual page whose statements the release makes wrong.
4. Check: `npm ci` if `node_modules` is missing, `npx quartz build`, then `uv run --script scripts/check-site-links.py` and `uv run --script scripts/check-site-navigation.py`.
5. Commit as `Document Tessera X.Y.Z` and push to the submodule's `main`.

Ask the user to deploy: `! cd website && npm run deploy`. Then confirm the live site:

```sh
curl -s https://keshwani.io/projects/tessera/ | grep -o "Version [0-9.]*"
curl -s https://keshwani.io/projects/tessera/docs/download | grep -o "Tessera-[0-9.]*-arm64\.dmg" | head -1
```

Last, move the submodule pointer in the main repository: `git add website` on a branch, commit as `Point website at the X.Y.Z manual`, open a pull request and ask the user to merge it.

## Report

Tell the user the tag and release URL, the tap commit, the installed version, whether the site is live, and anything left for them: relaunching Tessera, a deploy or a merge still to run.
