#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
NODE="$(command -v node)"
PORT="${FUSION_CODEX_GATEWAY_PORT:-8937}"
HUB_PORT="${FUSION_PORT:-8935}"
LABEL=com.austin.fusion-codex-gateway
DOMAIN="gui/$(id -u)"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DATA_DIR="${FUSION_DATA_DIR:-$HOME/.fusion-hub}"

mkdir -p "$(dirname "$PLIST")" "$DATA_DIR"
if [[ ! -f "$PLIST" ]]; then
  python3 - "$PLIST" "$LABEL" "$NODE" "$ROOT_DIR" "$PORT" "$HUB_PORT" "$DATA_DIR" <<'PY'
import os
import plistlib
import sys
from pathlib import Path

plist, label, node, root, port, hub_port, data_dir = sys.argv[1:]
env = {
    "FUSION_CODEX_GATEWAY_PORT": port,
    "FUSION_PORT": hub_port,
    "NO_PROXY": ",".join(filter(None, [os.environ.get("NO_PROXY"), "localhost", "127.0.0.1"])),
}
for key in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NODE_USE_ENV_PROXY"):
    if key in os.environ:
        env[key] = os.environ[key]
log = str(Path(data_dir) / "codex-gateway.log")
with open(plist, "xb") as file:
    plistlib.dump({
        "Label": label,
        "ProgramArguments": [node, str(Path(root) / "fusion-hub/src/codex-gateway.mjs")],
        "EnvironmentVariables": env,
        "RunAtLoad": True,
        "KeepAlive": True,
        "StandardOutPath": log,
        "StandardErrorPath": log,
    }, file)
PY
fi
if ! launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; then
  launchctl bootstrap "$DOMAIN" "$PLIST"
fi

for _ in {1..20}; do
  HEALTH="$(curl --noproxy '*' -fsS --max-time 1 "http://127.0.0.1:$PORT/api/health" 2>/dev/null || true)"
  if [[ "$HEALTH" == *'"service":"fusion-codex-gateway"'* ]]; then
    echo "Codex 后备网关已就绪。配置地址 http://127.0.0.1:$PORT/codex-proxy/v1"
    exit 0
  fi
  sleep 0.25
done
echo "无法启动 Codex 后备网关。日志在 $DATA_DIR/codex-gateway.log" >&2
exit 1
