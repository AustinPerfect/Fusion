#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
OUT_DIR="${1:-$ROOT_DIR/build/releases}"
VERSION="$(node -p 'require(process.argv[1]).version' "$ROOT_DIR/fusion-hub/package.json")"
RELEASE_NAME="$(node -p 'require(process.argv[1]).releaseName' "$ROOT_DIR/fusion-hub/package.json")"
NODE_VERSION="22.24.0"
TARGET_OS="14.0"

if [[ "$(uname -s)" != Darwin ]]; then
  echo "请在 macOS 上构建 Fusion 安装包。" >&2
  exit 1
fi
ARCH="$(uname -m)"
case "$ARCH" in
  arm64)
    NODE_ARCH=arm64
    NODE_SHA=f9ae3f7a1f6b2824904a30a5c9bb0b9cd9ef0d8fbc1f1c9545adaa5bc8f071b8
    ;;
  x86_64)
    NODE_ARCH=x64
    NODE_SHA=69056ebc84cffca68420333923a49f5add99040b42d3245d72d55f21b0f09322
    ;;
  *)
    echo "不支持的构建架构：$ARCH" >&2
    exit 1
    ;;
esac

mkdir -p "$OUT_DIR"
OUT_DIR="$(cd "$OUT_DIR" && pwd)"
DMG="$OUT_DIR/Fusion-$RELEASE_NAME-$VERSION-macOS-$ARCH.dmg"
if [[ -e "$DMG" ]]; then
  echo "安装包已存在：$DMG" >&2
  exit 1
fi
BUILD_DIR="$(mktemp -d "${TMPDIR:-/tmp}/fusion-dmg.XXXXXX")"
printf '构建目录 %s\n' "$BUILD_DIR"
VOLUME="$BUILD_DIR/volume"
CONTENTS="$VOLUME/Fusion.app/Contents"
RESOURCES="$CONTENTS/Resources"
mkdir -p "$CONTENTS/MacOS" "$CONTENTS/Helpers" "$RESOURCES/fusion-hub/src"

ARCHIVE="node-v$NODE_VERSION-darwin-$NODE_ARCH.tar.xz"
NODE_ARCHIVE="${FUSION_NODE_ARCHIVE:-$BUILD_DIR/$ARCHIVE}"
if [[ -z "${FUSION_NODE_ARCHIVE:-}" ]]; then
  echo "正在下载 Node.js $NODE_VERSION ($NODE_ARCH)"
  curl -fLSs --retry 2 "https://nodejs.org/dist/v$NODE_VERSION/$ARCHIVE" -o "$NODE_ARCHIVE"
fi
printf '%s  %s\n' "$NODE_SHA" "$NODE_ARCHIVE" | shasum -a 256 -c -
NODE_DIR="${ARCHIVE%.tar.xz}"
tar -xJf "$NODE_ARCHIVE" -C "$BUILD_DIR" "$NODE_DIR/bin/node" "$NODE_DIR/LICENSE"
install -m 755 "$BUILD_DIR/$NODE_DIR/bin/node" "$CONTENTS/Helpers/node"
install -m 644 "$BUILD_DIR/$NODE_DIR/LICENSE" "$RESOURCES/Node-LICENSE.txt"
"$CONTENTS/Helpers/node" -e 'require("node:sqlite")'

echo "构建 Fusion 界面和原生窗口"
FUSION_FRONTEND_BUILD="$RESOURCES/frontend" npm --prefix "$ROOT_DIR/xpressclaw/frontend" run build
xcrun swiftc -O -parse-as-library -target "$ARCH-apple-macos$TARGET_OS" \
  "$ROOT_DIR/macos/FusionWindow.swift" "$ROOT_DIR/macos/FusionBrowser.swift" -o "$CONTENTS/MacOS/FusionWindow"
install -m 755 "$ROOT_DIR/macos/start-hub.sh" "$RESOURCES/start-hub.sh"
install -m 644 "$ROOT_DIR"/fusion-hub/src/*.mjs "$RESOURCES/fusion-hub/src"
install -m 644 "$ROOT_DIR/fusion-hub/package.json" "$RESOURCES/fusion-hub/package.json"
install -m 644 "$ROOT_DIR/LICENSE" "$ROOT_DIR/THIRD_PARTY_NOTICES.md" "$RESOURCES"
install -m 644 "$ROOT_DIR/macos/Fusion.icns" "$RESOURCES/Fusion.icns"
install -m 644 "$ROOT_DIR/macos/Info.plist" "$CONTENTS/Info.plist"
/usr/libexec/PlistBuddy \
  -c "Set :CFBundleExecutable FusionWindow" \
  -c "Set :CFBundleIdentifier com.austin.fusion" \
  -c "Set :CFBundleDisplayName Fusion" \
  -c "Set :CFBundleName Fusion" \
  -c "Set :CFBundleShortVersionString $VERSION" \
  -c "Add :CFBundleVersion string $VERSION" \
  -c "Add :CFBundleIconFile string Fusion.icns" \
  -c "Add :LSMinimumSystemVersion string $TARGET_OS" "$CONTENTS/Info.plist"
plutil -lint "$CONTENTS/Info.plist"

xattr -cr "$VOLUME/Fusion.app"
codesign --force --sign - "$VOLUME/Fusion.app"
codesign --verify --deep --strict "$VOLUME/Fusion.app"

ln -s /Applications "$VOLUME/Applications"
cat > "$VOLUME/安装说明.txt" <<INSTALL_NOTES
Fusion $RELEASE_NAME ($VERSION)

1. 把 Fusion.app 拖到 Applications。
2. 在「应用程序」里打开 Fusion。应用会启动本机 Fusion Hub，或复用已运行的 Hub。
3. 发起模型任务前，先安装并登录相应的 Codex、Antigravity 或豆包 CLI。

安装包包含 Fusion 界面、Hub 和 Node.js。本机账号与项目历史保存在原有目录。
这是本地预览构建，使用临时签名，尚未通过 Apple 公证。
源码及 CLI 配置说明：https://github.com/AustinPerfect/Fusion
INSTALL_NOTES

hdiutil create -quiet -fs APFS -format UDZO -volname "Fusion 安装" -srcfolder "$VOLUME" "$DMG"
hdiutil verify "$DMG"
printf '安装包：%s\n' "$DMG"
