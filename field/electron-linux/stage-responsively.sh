#!/usr/bin/env bash
# Build phase. Checks out one exact revision of the subject application and
# produces a packaged Linux x86_64 build. The revision arrives in `revision`,
# set by the campaign adapter's per-run phase context.
set -euo pipefail

test -n "${revision:-}" || { echo "revision is not set" >&2; exit 2; }

cd /work
git checkout -q --force "$revision"
git clean -qfd desktop-app/src

cd /work/desktop-app
export CI=true
export ELECTRON_CACHE=/work/.cache/electron
export ELECTRON_BUILDER_CACHE=/work/.cache/electron-builder

yarn run build:main >/dev/null
yarn run build:renderer >/dev/null
rm -rf release/build
npx electron-builder build --linux dir --publish never >/dev/null

test -x release/build/linux-unpacked/responsivelyapp
echo "staged $revision"
