#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
export FUSION_WORKSPACE="${FUSION_WORKSPACE:-$ROOT_DIR}"
export FUSION_PORT="${FUSION_PORT:-8935}"

echo "🚀 启动 Fusion 主控制面板与多模型协同引擎..."
echo "   控制面板地址: http://127.0.0.1:${FUSION_PORT}/dashboard"
echo "   默认工作目录: ${FUSION_WORKSPACE}"
exec node "${ROOT_DIR}/fusion-hub/src/server.mjs"
