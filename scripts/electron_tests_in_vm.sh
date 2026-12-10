#!/bin/zsh
# Runs the Electron suite inside a Tart macOS VM, so test windows and window screenshots stay off
# the host desktop. The VM sees only this checkout, read-only, and tests run on a copy inside it.
# Setup and usage: docs/TESTING_IN_A_VM.md. Extra arguments go to Playwright.
# TESSERA_ELECTRON_PERF and TESSERA_VISUAL_QA pass through to the guest, because tart exec does not forward the host environment.
set -uo pipefail
VM=${TESSERA_TEST_VM:-tessera-test}
ROOT=${0:A:h:h}
NODE_VERSION=$(node -v) || { echo "Node is not on the host PATH." >&2; exit 2; }

if tart exec "$VM" true 2>/dev/null; then
  echo "The VM \"$VM\" is already running. Stop it with: tart stop $VM" >&2
  exit 2
fi
# Braces matter: zsh reads a bare $ROOT:ro as the :r modifier.
tart run --no-graphics --dir="tessera:${ROOT}:ro" "$VM" >/dev/null 2>&1 &
trap 'tart stop "$VM" >/dev/null 2>&1' EXIT
for i in {1..60}; do tart exec "$VM" true 2>/dev/null && break; sleep 3; done
tart exec "$VM" true 2>/dev/null || { echo "The VM \"$VM\" did not start." >&2; exit 2; }

tart exec "$VM" zsh -c '
  # The guest runs the same Node release as the host, from the official build, kept between runs.
  want=$1; packaged=$2; export TESSERA_ELECTRON_PERF=$3 TESSERA_VISUAL_QA=$4; shift 4
  node_dir=$HOME/.cache/tessera-node/node-$want-darwin-arm64
  if [ ! -x "$node_dir/bin/node" ]; then
    tarball=node-$want-darwin-arm64.tar.gz
    mkdir -p ~/.cache/tessera-node && cd ~/.cache/tessera-node \
      && curl -fsSLO "https://nodejs.org/dist/$want/$tarball" \
      && curl -fsSL "https://nodejs.org/dist/$want/SHASUMS256.txt" | grep " $tarball\$" | shasum -a 256 -c - >/dev/null \
      && tar -xzf "$tarball" && rm "$tarball" \
      || { echo "Could not install Node $want in the VM."; exit 2; }
  fi
  export PATH=$node_dir/bin:/opt/homebrew/bin:$PATH
  [ "$(node -v)" = "$want" ] || { echo "The VM runs Node $(node -v), not the host version $want."; exit 2; }
  echo "Node $want on the host and in the VM"
  # Window-size tests need a display larger than the 1024x768 the guest boots with.
  id=$(displayplacer list | sed -n "s/^Persistent screen id: //p" | head -1)
  mode=$(displayplacer list | sed -n "s/^ *mode \([0-9]*\): res:1920x1200 .*scaling:on.*/\1/p" | head -1)
  [ -n "$id" ] && [ -n "$mode" ] && displayplacer "id:$id mode:$mode" >/dev/null 2>&1
  mkdir -p ~/tessera && rsync -a --delete --exclude /.git --exclude "/dist*" --exclude "/release*" \
    --exclude /.cache --exclude /website --exclude /test-results --exclude /playwright-report \
    "/Volumes/My Shared Files/tessera/" ~/tessera/ || exit 2
  cd ~/tessera || exit 2
  (npm run build -- --mode electron && npm run electron:build-main) > /tmp/tessera-build.log 2>&1 \
    || { tail -30 /tmp/tessera-build.log; echo "Build failed in the VM."; exit 2; }
  node scripts/check_bundle_budget.mjs dist | tail -1
  # TESSERA_VM_PACKAGED=1 on the host builds the app bundle in the VM and runs the tests against it.
  if [ "$packaged" = 1 ]; then
    npx electron-builder --mac --dir >> /tmp/tessera-build.log 2>&1 || { tail -30 /tmp/tessera-build.log; echo "Packaging failed in the VM."; exit 2; }
    export TESSERA_APP_BINARY=$(echo $PWD/release/mac-*/Tessera.app/Contents/MacOS/Tessera) TESSERA_SKIP_BUILD=1
    echo "Testing the packaged app"
  fi
  npx playwright test -c tests/e2e-electron/playwright.electron.config.ts --output=/tmp/tessera-pw "$@" > /tmp/tessera-electron.log 2>&1
  code=$?
  grep -E "^ +[0-9]+ (passed|failed|flaky|skipped|did not run)|^ +[0-9]+\) " /tmp/tessera-electron.log | sort -u
  [ $code -ne 0 ] && grep -A25 -E "^ +[0-9]+\) " /tmp/tessera-electron.log | head -150
  exit $code
' vm "$NODE_VERSION" "${TESSERA_VM_PACKAGED:-0}" "${TESSERA_ELECTRON_PERF:-}" "${TESSERA_VISUAL_QA:-}" "$@"
