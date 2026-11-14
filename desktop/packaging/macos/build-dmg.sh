#!/usr/bin/env bash
# Packages the release build of the desktop app as Nexow.app inside an UNSIGNED .dmg,
# with Qt 6 (incl. Qt WebEngine's QtWebEngineProcess helper) bundled by macdeployqt.
#
#   cargo build --release -p nexow-desktop      # from desktop/
#   desktop/packaging/macos/build-dmg.sh [OUT_DIR]
#
# Writes OUT_DIR/Nexow-macos-<arch>.dmg (default OUT_DIR: desktop/target/macos).
# Unsigned: on first launch macOS asks the user to confirm (right-click -> Open, or
# System Settings -> Privacy & Security). Signing + notarization come with a Developer ID.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DESKTOP="$(cd "$HERE/../.." && pwd)"
OUT="${1:-$DESKTOP/target/macos}"
BIN="$DESKTOP/target/release/nexow-desktop"
APP="$OUT/Nexow.app"
ARCH="$(uname -m)"
VERSION="$(sed -n 's/^version = "\(.*\)"/\1/p' "$DESKTOP/Cargo.toml" | head -1)"

[ -x "$BIN" ] || { echo "no release build at $BIN: run cargo build --release -p nexow-desktop" >&2; exit 1; }
QMAKE_BIN="${QMAKE:-${QT_ROOT_DIR:+$QT_ROOT_DIR/bin/qmake}}"
QT_BIN="$(dirname "${QMAKE_BIN:-$(command -v qmake)}")"
[ -x "$QT_BIN/macdeployqt" ] || { echo "macdeployqt not found next to qmake ($QT_BIN)" >&2; exit 1; }

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$BIN" "$APP/Contents/MacOS/nexow-desktop"
cp "$DESKTOP/packaging/icons/nexow.icns" "$APP/Contents/Resources/nexow.icns"
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Nexow</string>
  <key>CFBundleDisplayName</key><string>Nexow</string>
  <key>CFBundleIdentifier</key><string>ai.nexow.desktop</string>
  <key>CFBundleExecutable</key><string>nexow-desktop</string>
  <key>CFBundleIconFile</key><string>nexow.icns</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${VERSION}</string>
  <key>CFBundleVersion</key><string>${VERSION}</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSMicrophoneUsageDescription</key><string>Nexow uses the microphone for voice (Kwami) and recordings.</string>
  <key>NSCameraUsageDescription</key><string>Nexow uses the camera for camera widgets and recordings.</string>
</dict>
</plist>
PLIST

# Bundles Qt frameworks, the QML modules the app imports, and QtWebEngineCore's helper.
"$QT_BIN/macdeployqt" "$APP" -qmldir="$DESKTOP/app/qml" -always-overwrite

DMG="$OUT/Nexow-macos-$ARCH.dmg"
rm -f "$DMG"
hdiutil create -volname "Nexow" -srcfolder "$APP" -ov -format UDZO "$DMG"
echo "built $DMG ($(du -h "$DMG" | cut -f1))"
