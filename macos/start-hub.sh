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
ready() {
  local response
  response="$(/usr/bin/curl --noproxy '*' -fsS --max-time 0.6 "$BASE/api/health" 2>/dev/null)" &&
    [[ "$response" == *'"status":"ok"'* && "$response" == *'"git_hash":"fusion"'* ]]
}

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
