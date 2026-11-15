#!/usr/bin/env bash
# Packages the release build of the desktop app as a self-contained AppImage: the binary
# plus Qt 6 (incl. Qt WebEngine's QtWebEngineProcess, resources and locales), so it runs
# on a Linux desktop without Qt installed.
#
#   cargo build --release -p nexow-desktop      # from desktop/
#   desktop/packaging/linux/build-appimage.sh [OUT_DIR]
#
# Writes OUT_DIR/Nexow-x86_64.AppImage (default OUT_DIR: desktop/target/appimage).
# Needs curl and Qt 6 found through $QMAKE, $QT_ROOT_DIR/bin/qmake, or qmake6/qmake on
# PATH (the same order desktop/app/build.rs uses).
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DESKTOP="$(cd "$HERE/../.." && pwd)"
OUT="${1:-$DESKTOP/target/appimage}"
BIN="$DESKTOP/target/release/nexow-desktop"
TOOLS="$OUT/tools"
APPDIR="$OUT/AppDir"

# Pinned tool releases (https://github.com/linuxdeploy).
LINUXDEPLOY_URL="https://github.com/linuxdeploy/linuxdeploy/releases/download/1-alpha-20251107-1/linuxdeploy-x86_64.AppImage"
PLUGIN_QT_URL="https://github.com/linuxdeploy/linuxdeploy-plugin-qt/releases/download/1-alpha-20250213-1/linuxdeploy-plugin-qt-x86_64.AppImage"

[ -x "$BIN" ] || { echo "no release build at $BIN: run cargo build --release -p nexow-desktop" >&2; exit 1; }

qt6_qmake() {
  local candidate
  for candidate in "${QMAKE:-}" "${QT_ROOT_DIR:+$QT_ROOT_DIR/bin/qmake}" qmake6 qmake; do
    [ -n "$candidate" ] || continue
    if "$candidate" -query QT_VERSION 2>/dev/null | grep -q '^6\.'; then
      echo "$candidate"
      return
    fi
  done
  echo "no Qt 6 qmake found (set QMAKE)" >&2
  exit 1
}
export QMAKE="$(qt6_qmake)"
echo "Qt $("$QMAKE" -query QT_VERSION) from $QMAKE"

mkdir -p "$TOOLS"
for url in "$LINUXDEPLOY_URL" "$PLUGIN_QT_URL"; do
  file="$TOOLS/$(basename "$url")"
  [ -x "$file" ] || { curl -fsSL -o "$file" "$url"; chmod +x "$file"; }
done

# No FUSE in CI containers: run the tool AppImages by extracting them.
export APPIMAGE_EXTRACT_AND_RUN=1
# linuxdeploy-plugin-qt deploys the QML modules the app's QML imports (QtWebEngine,
# QtWebChannel, QtQuick...), found by scanning these sources.
export QML_SOURCES_PATHS="$DESKTOP/app/qml"
# The icon file name must match the .desktop entry's Icon= (ai.nexow.Nexow).
cp "$DESKTOP/packaging/icons/nexow.png" "$OUT/ai.nexow.Nexow.png"

rm -rf "$APPDIR"
cd "$OUT"
export OUTPUT="Nexow-x86_64.AppImage"
"$TOOLS/linuxdeploy-x86_64.AppImage" \
  --appdir "$APPDIR" \
  --executable "$BIN" \
  --desktop-file "$DESKTOP/packaging/linux/ai.nexow.Nexow.desktop" \
  --icon-file "$OUT/ai.nexow.Nexow.png" \
  --plugin qt \
  --output appimage

echo "built $OUT/$OUTPUT ($(du -h "$OUT/$OUTPUT" | cut -f1))"
