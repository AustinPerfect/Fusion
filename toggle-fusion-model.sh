#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
ACTION="${1:-status}"
CFG="${CODEX_HOME:-$HOME/.codex}/config.toml"
PLIST="$HOME/Library/LaunchAgents/com.austin.fusion-hub.plist"
DOMAIN="gui/$(id -u)"
SERVICE="$DOMAIN/com.austin.fusion-hub"
PORT="${FUSION_PORT:-8935}"

case "$ACTION" in
  on)
    if [[ ! -f "$PLIST" ]]; then
      NODE="$(command -v node)" || { echo "请先安装 Node.js 22.15 或以上版本。" >&2; exit 1; }
      mkdir -p "$(dirname "$PLIST")"
      python3 - "$PLIST" "$NODE" "$ROOT_DIR" "$PORT" <<'PY'
import os
import plistlib
import sys

plist, node, root, port = sys.argv[1:]
environment = {"PATH": os.environ["PATH"], "FUSION_PORT": port, "FUSION_WORKSPACE": root}
for key in ("CODEX_HOME", "FUSION_WORKSPACE", "FUSION_DATA_DIR", "FUSION_CODEX_BIN",
            "FUSION_AGY_BIN", "FUSION_DOUBAO_BIN", "FUSION_MODEL_CATALOG"):
    if key in os.environ:
        environment[key] = os.environ[key]
with open(plist, "xb") as output:
    plistlib.dump({
        "Label": "com.austin.fusion-hub",
        "ProgramArguments": [node, root + "/fusion-hub/src/server.mjs"],
        "EnvironmentVariables": environment,
        "RunAtLoad": True,
        "KeepAlive": True,
    }, output)
PY
    fi
    if ! launchctl print "$SERVICE" >/dev/null 2>&1; then
      launchctl bootstrap "$DOMAIN" "$PLIST"
    fi
    echo "Fusion Hub 已配置为后台服务。"
    ;;
  off)
    if [[ -f "$CFG" ]]; then
      python3 - "$CFG" <<'PY'
import re
import sys
from pathlib import Path

config = Path(sys.argv[1])
original = config.read_text(encoding="utf-8")
updated = re.sub(r'\n?# BEGIN fusion-(model|provider)-managed[\s\S]*?# END fusion-\1-managed\n?', '\n', original)
if updated != original:
    config.write_text(updated, encoding="utf-8")
PY
    fi
    if launchctl print "$SERVICE" >/dev/null 2>&1; then
      launchctl bootout "$SERVICE"
    fi
    echo "Fusion Hub 后台服务已停止。"
    ;;
  restart)
    if launchctl print "$SERVICE" >/dev/null 2>&1; then
      launchctl kickstart -k "$SERVICE"
    else
      exec "$0" on
    fi
    ;;
  status)
    launchctl print "$SERVICE" 2>/dev/null | grep -E "state =|pid =" || echo "LaunchAgent 未运行"
    curl -fsS --max-time 2 "http://127.0.0.1:$PORT/api/health" 2>/dev/null || echo "HTTP 服务未响应"
    echo ""
    ;;
  *)
    echo "用法: $0 [on|off|restart|status]" >&2
    exit 1
    ;;
esac
