#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
export FUSION_WORKSPACE="${FUSION_WORKSPACE:-$ROOT_DIR}"
export FUSION_PORT="${FUSION_PORT:-8935}"

PANEL_URL="http://127.0.0.1:${FUSION_PORT}/dashboard"
HEALTH="$(curl --noproxy '*' -fsS --max-time 2 "http://127.0.0.1:${FUSION_PORT}/api/health" 2>/dev/null || true)"
if [[ "$HEALTH" == *'"status":"ok"'* && "$HEALTH" == *'"git_hash":"fusion"'* ]]; then
  echo "Fusion Hub 已在运行。控制面板 $PANEL_URL"
  exit 0
fi

echo "🚀 启动 Fusion 主控制面板与多模型协同引擎..."
echo "   控制面板地址: $PANEL_URL"
echo "   默认工作目录: ${FUSION_WORKSPACE}"
exec node "${ROOT_DIR}/fusion-hub/src/server.mjs"
