#!/usr/bin/env bash
set -euo pipefail
umask 077

RESOURCES="$(cd "$(dirname "$0")" && pwd)"
HELPERS="$(cd "$RESOURCES/../Helpers" && pwd)"
NODE="$HELPERS/node"
export PATH="$HELPERS:$PATH:/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin"
export FUSION_HOST="127.0.0.1"
export FUSION_PORT="${FUSION_PORT:-8935}"
export FUSION_DATA_DIR="${FUSION_DATA_DIR:-$HOME/.fusion-hub}"
export FUSION_MODELS_PATH="${FUSION_MODELS_PATH:-$FUSION_DATA_DIR/fusion-models.json}"
export FUSION_FRONTEND_BUILD="$RESOURCES/frontend"
export FUSION_WORKSPACE="${FUSION_WORKSPACE:-$HOME/Documents}"
if [[ ! -d "$FUSION_WORKSPACE" ]]; then FUSION_WORKSPACE="$HOME"; fi

if [[ ! "$FUSION_PORT" =~ ^[1-9][0-9]{0,4}$ ]] || (( FUSION_PORT > 65535 )); then
  echo "Fusion Hub 端口无效。" >&2
  exit 1
fi
BASE="http://127.0.0.1:$FUSION_PORT"
health() {
  /usr/bin/curl --noproxy '*' -fsS --max-time 0.8 "$BASE/api/health" 2>/dev/null || true
}
ready() {
  local response
  response="$(health)"
  [[ "$response" == *'"status":"ok"'* && "$response" == *'"git_hash":"fusion"'* ]]
}

# If an older Fusion Hub is running idle on this port, smoothly restart into the bundled version.
EXISTING_HEALTH="$(health)"
if [[ "$EXISTING_HEALTH" == *'"status":"ok"'* && "$EXISTING_HEALTH" == *'"git_hash":"fusion"'* ]]; then
  SHOULD_RESTART="$("$NODE" -e '
    const fs = require("node:fs");
    try {
      const pkg = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      const live = JSON.parse(process.argv[2]);
      const sameVersion = live.version === pkg.version && live.release === pkg.releaseName;
      const busy = Number(live.active_runs || 0) > 0;
      process.stdout.write(!sameVersion && !busy ? "yes" : "no");
    } catch { process.stdout.write("no"); }
  ' "$RESOURCES/fusion-hub/package.json" "$EXISTING_HEALTH" 2>/dev/null || echo no)"
  if [[ "$SHOULD_RESTART" == "yes" ]]; then
    OLD_PIDS="$(/usr/sbin/lsof -ti "tcp:$FUSION_PORT" -sTCP:LISTEN 2>/dev/null || true)"
    if [[ -n "$OLD_PIDS" ]]; then
      for pid in $OLD_PIDS; do
        CMD="$(/bin/ps -p "$pid" -o command= 2>/dev/null || true)"
        if [[ "$CMD" == *"fusion-hub/src/server.mjs"* ]]; then
          kill -TERM "$pid" 2>/dev/null || true
        fi
      done
      for _ in {1..16}; do
        if ! ready; then break; fi
        sleep 0.2
      done
    fi
  fi
fi

if ! ready; then
  mkdir -p "$FUSION_DATA_DIR"
  LOG="$FUSION_DATA_DIR/desktop-hub.log"
  nohup "$NODE" "$RESOURCES/fusion-hub/src/server.mjs" </dev/null >>"$LOG" 2>&1 &
  for _ in {1..30}; do
    if ready; then break; fi
    sleep 0.25
  done
  if ! ready; then
    printf '无法启动 Fusion Hub。请检查端口 %s 与日志：\n%s\n' "$FUSION_PORT" "$LOG" >&2
    exit 1
  fi
fi
printf '%s/conversations/new\n' "$BASE"
