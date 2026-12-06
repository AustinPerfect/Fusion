#!/usr/bin/env bash
set -euo pipefail
ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
"$ROOT_DIR/toggle-fusion-model.sh" restart
exec "$ROOT_DIR/macos/launch" --browser
