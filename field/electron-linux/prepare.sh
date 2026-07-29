#!/usr/bin/env bash
# Prepare phase. Builds the pinned x86_64 worker image and materializes the
# subject checkout with its locked dependencies. This is the only phase allowed
# to use the network: every later phase runs the application offline.
set -euo pipefail

: "${CAMPAIGN_IMAGE:?}" "${CAMPAIGN_SUBJECT:?}" "${CAMPAIGN_FIELD:?}"
: "${CAMPAIGN_REPOSITORY:?}" "${CAMPAIGN_DEPS_MARKER:?}" "${CAMPAIGN_INSTALL:?}"

docker build --platform linux/amd64 -t "$CAMPAIGN_IMAGE" "$CAMPAIGN_FIELD" >/dev/null

# The builder can report success before the tag is resolvable in the image
# store, and a later phase that cannot see the image looks like a build failure.
# Prove the tag is usable here, where it is still the prepare phase's problem.
built=""
for _ in $(seq 1 30); do
  if docker image inspect "$CAMPAIGN_IMAGE" >/dev/null 2>&1; then built=yes; break; fi
  sleep 2
done
test -n "$built" || { echo "worker image never became resolvable" >&2; exit 1; }

# Fail closed on the declared bound: this campaign only produces x86_64 Linux
# evidence, so a natively-built worker is a hard error, never a silent fallback.
arch="$(docker image inspect --format '{{.Architecture}}' "$CAMPAIGN_IMAGE")"
test "$arch" = "amd64" || { echo "worker image is $arch, not amd64" >&2; exit 1; }

if [ ! -d "$CAMPAIGN_SUBJECT/.git" ]; then
  mkdir -p "$(dirname "$CAMPAIGN_SUBJECT")"
  git clone -q "$CAMPAIGN_REPOSITORY" "$CAMPAIGN_SUBJECT"
fi

if [ ! -d "$CAMPAIGN_SUBJECT/$CAMPAIGN_DEPS_MARKER" ]; then
  docker run --rm --platform linux/amd64 \
    -v "$CAMPAIGN_SUBJECT:/work" -v "$CAMPAIGN_FIELD:/field:ro" \
    "$CAMPAIGN_IMAGE" bash -lc "
      set -eu
      export CI=true
      export ELECTRON_CACHE=/work/.cache/electron
      export ELECTRON_BUILDER_CACHE=/work/.cache/electron-builder
      $CAMPAIGN_INSTALL" >/dev/null
fi

echo "prepared $(git -C "$CAMPAIGN_SUBJECT" rev-parse --short HEAD)"
