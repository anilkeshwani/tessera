# Running the Electron tests in a VM

`scripts/electron_tests_in_vm.sh` runs the Electron suite (`tests/e2e-electron`) inside a macOS virtual machine. The suite launches the real app, so on the host its windows open on the desktop and its helper captures them with `screencapture`. Inside the VM the same tests run unchanged on a display that is not the developer's.

The browser suite (`tests/e2e`) uses headless Chromium and needs no VM.

## One-time setup

The script needs an Apple silicon Mac, [Tart](https://github.com/openai/tart) and a VM named `tessera-test`.

```sh
brew trust openai/tools
brew install openai/tools/tart
tart clone ghcr.io/cirruslabs/macos-tahoe-base:latest tessera-test
tart set tessera-test --cpu 6 --memory 8192
tart run --no-graphics tessera-test &
tart exec tessera-test /opt/homebrew/bin/brew install displayplacer
tart stop tessera-test
```

The image download is about 25 GB and the VM takes about 34 GB on disk. The base image ships Homebrew. `displayplacer` switches the guest display to 1920x1200, because the guest boots at 1024x768 and the window-size tests need more room.

## Run the suite

```sh
zsh scripts/electron_tests_in_vm.sh
```

Arguments after the script name go to Playwright, for example a spec path or `--grep`.

The script:

1. Starts the VM without a window and shares the checkout it lives in, read-only.
2. Installs the host's Node release in the guest if it is missing. The build comes from nodejs.org, the script checks its SHA-256 sum and the guest keeps it in `~/.cache/tessera-node` for later runs. The run stops if the guest's `node -v` differs from the host's.
3. Copies the checkout, including `node_modules`, to the guest's disk. The host and the guest are both macOS on Apple silicon, so the installed packages work in both.
4. Builds the Electron bundle, checks the startup budget and runs the suite.
5. Prints the pass and fail counts, prints failure details and exits with Playwright's exit code.
6. Stops the VM.

Set `TESSERA_TEST_VM` to use a VM with another name. The script refuses to start while that VM is already running, because the shared folder is fixed when the VM starts.

## Limits

- The first run after the host's Node version changes needs network access in the guest, to download that release.
- Logs stay in the guest under `/tmp` and are lost when the image is replaced. Read them with `tart exec tessera-test cat /tmp/tessera-electron.log` while the VM runs.
- A run takes about four minutes for the tests, plus the boot, the copy and the build.

## Testing the packaged app

`TESSERA_VM_PACKAGED=1 zsh scripts/electron_tests_in_vm.sh packaged` builds the app bundle inside the VM and runs the tests against it. The specs that need a packaged app (`electron_packaged.spec.ts`, `obsidian_links_packaged.spec.ts`) skip in a normal run. Registering a link scheme with macOS works only from a bundle, so this is the one place that exercises the setting "Open Obsidian links in Tessera" for real, and it leaves the host's link handlers untouched.
