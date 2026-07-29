#!/usr/bin/env bash
# Launch phase. Starts the packaged application inside the offline worker, plus
# the loopback fixture server when the scenario needs one, then hands control to
# the probe's API. The container is the campaign's only owned runtime state.
#
# The application under test is supplied by the campaign, not hard-coded here:
# APP_BIN and SCENARIO come from the campaign spec, so one adapter serves every
# electron-linux application.
set -euo pipefail

: "${APP_BIN:?}" "${SCENARIO:?}"

fixture=()
if [ -n "${FIXTURE_DIR:-}" ]; then
  node /probe/serve-static-fallback.mjs "/probe/fixtures/$FIXTURE_DIR" 8181 &
  fixture=(--fixture http://127.0.0.1:8181/)
fi

xvfb-run -a --server-args="-screen 0 1600x1000x24" \
  node /probe/probe-electron.mjs serve \
    --app "$APP_BIN" \
    --cwd "$(dirname "$APP_BIN")" \
    --scenario "$SCENARIO" \
    --variant "${VARIANT:-default}" \
    "${fixture[@]}" \
    --playwright /pw/node_modules/playwright/index.mjs \
    --port 8930
