#!/usr/bin/env bash
# Build phase for upscayl. Checks out one exact revision and produces a packaged
# Linux x86_64 build. The revision arrives in `revision`, set by the campaign
# adapter's per-run phase context.
set -euo pipefail

test -n "${revision:-}" || { echo "revision is not set" >&2; exit 2; }

cd /work
git checkout -q --force "$revision"
git clean -qfd renderer electron common

export CI=true
export ELECTRON_CACHE=/work/.cache/electron
export ELECTRON_BUILDER_CACHE=/work/.cache/electron-builder

rm -rf dist
npm run pack-app >/dev/null

test -x dist/linux-unpacked/upscayl
echo "staged $revision"
