#!/usr/bin/env bash
# Neighboring-legal-behavior control. On the same affected build the campaign
# just reproduced, a different printable key in the same focused guest input
# must still reach the page. This separates "the application swallows one exact
# key" from "the harness cannot deliver keys at all".
set -euo pipefail

: "${CAMPAIGN_MIN_CONTAINER:?}"

result="$(docker exec "$CAMPAIGN_MIN_CONTAINER" node /probe/probe-electron.mjs ask control)"
echo "$result"

node -e '
  const control = JSON.parse(process.argv[1]);
  if (control.legal !== true) {
    throw new Error(`neighboring legal behavior failed: ${JSON.stringify(control)}`);
  }
' "$result"
