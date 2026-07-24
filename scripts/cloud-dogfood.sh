#!/usr/bin/env bash
set -euo pipefail

LAB_ROOT=$(cd "$(dirname "$0")/.." && pwd)
CLOUD_REPO=${REPROIT_CLOUD_REPO:-"$LAB_ROOT/../reproit-cloud"}
DEPLOY_REPO=${REPROIT_CLOUD_DEPLOY_REPO:-"$LAB_ROOT/../reproit-cloud-deploy"}
REPROIT_BIN=${REPROIT_BIN:-"$LAB_ROOT/../reproit-cli/target/debug/reproit"}
WEB_RUNNER=${REPROIT_WEB_RUNNER_DIR:-"$LAB_ROOT/../reproit-cli/runners/web"}
PLAYWRIGHT_CACHE=${PLAYWRIGHT_BROWSERS_PATH:-"$HOME/Library/Caches/ms-playwright"}
CLOUD_PORT=${CLOUD_PORT:-18080}
PROJECT="reproit-cloud-lab-$$"
WORK="$LAB_ROOT/.work/cloud-$PROJECT"
ARTIFACTS="$LAB_ROOT/artifacts/cloud-self-host"
OVERRIDE="$WORK/compose.override.yml"
HOME_DIR="$WORK/home"
rm -rf "$ARTIFACTS"
mkdir -p "$WORK" "$ARTIFACTS" "$HOME_DIR"
chmod 700 "$WORK" "$HOME_DIR"

cleanup() {
  docker compose -p "$PROJECT" -f "$CLOUD_REPO/compose.yml" -f "$OVERRIDE" down -v --remove-orphans >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT INT TERM

cat >"$OVERRIDE" <<YAML
services:
  pg:
    ports: !reset []
  cloud:
    ports: !override
      - "127.0.0.1:${CLOUD_PORT}:8080"
    environment:
      REPROIT_PUBLIC_URL: "http://127.0.0.1:${CLOUD_PORT}"
YAML

compose=(docker compose -p "$PROJECT" -f "$CLOUD_REPO/compose.yml" -f "$OVERRIDE")
echo ">>> build and bootstrap isolated self-host stack"
BOOT=$(cd "$CLOUD_REPO" && "${compose[@]}" run --build --rm cloud init \
  --email lab@example.invalid --password lab-only-change-me --project StressLab 2>&1)
APP=$(printf '%s\n' "$BOOT" | sed -n 's/.*appId: \([^)]*\)).*/\1/p' | tail -1)
KEY=$(printf '%s\n' "$BOOT" | sed -n 's/.*store it now): \(sk_live_[^ ]*\).*/\1/p' | tail -1)
if [[ -z "$APP" || -z "$KEY" ]]; then
  printf '%s\n' "$BOOT" | sed -E 's/sk_live_[A-Za-z0-9_-]+/[REDACTED]/g' >"$ARTIFACTS/bootstrap-error.log"
  echo "cloud bootstrap did not return app/key; see redacted bootstrap-error.log" >&2
  exit 1
fi

cd "$CLOUD_REPO"
"${compose[@]}" up -d cloud
for _ in $(seq 1 120); do
  curl -fsS "http://127.0.0.1:${CLOUD_PORT}/ready" >/dev/null 2>&1 && break
  sleep 1
done
curl -fsS "http://127.0.0.1:${CLOUD_PORT}/ready" >/dev/null

echo ">>> API ingest -> bucket -> replay-package smoke"
SMOKE_DEV_OPEN=1 SMOKE_KEY="$KEY" SMOKE_APP="$APP" \
  "$DEPLOY_REPO/smoke.sh" "http://127.0.0.1:${CLOUD_PORT}" | tee "$ARTIFACTS/api-smoke.log"

echo ">>> scan the self-hosted dashboard"
mkdir -p "$WORK/scan"
(
  cd "$WORK/scan"
  HOME="$HOME_DIR" REPROIT_WEB_RUNNER_DIR="$WEB_RUNNER" PLAYWRIGHT_BROWSERS_PATH="$PLAYWRIGHT_CACHE" \
    "$REPROIT_BIN" --yes scan "http://127.0.0.1:${CLOUD_PORT}" --budget 30
) >"$ARTIFACTS/dashboard-scan.log" 2>&1
rm -rf "$ARTIFACTS/dashboard-evidence"
cp -R "$WORK/scan/.reproit" "$ARTIFACTS/dashboard-evidence"

cat >"$ARTIFACTS/result.json" <<JSON
{
  "schemaVersion": 1,
  "target": "cloud-self-host",
  "status": "pass",
  "checks": ["health", "readiness", "ingest", "bucket", "replay-package", "dashboard-scan"]
}
JSON
echo "cloud dogfood passed; artifacts: $ARTIFACTS"
