#!/usr/bin/env bash
set -euo pipefail
ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
APP="$ROOT_DIR/Fusion 主控制面板.app"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
swiftc -parse-as-library "$ROOT_DIR/macos/FusionWindow.swift" "$ROOT_DIR/macos/FusionBrowser.swift" -o "$APP/Contents/MacOS/FusionWindow"
install -m 755 "$ROOT_DIR/macos/launch" "$APP/Contents/MacOS/launch"
install -m 644 "$ROOT_DIR/macos/Fusion.icns" "$APP/Contents/Resources/Fusion.icns"
install -m 644 "$ROOT_DIR/macos/Info.plist" "$APP/Contents/Info.plist"
echo "$APP"
