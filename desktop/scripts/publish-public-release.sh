#!/usr/bin/env bash
# Publishes a desktop release where visitors download it: copies the Windows file of the
# internal release TAG (made by .github/workflows/desktop.yml in the private repo) to a
# release of the public downloads repo, nexow-ai/nexow-desktop, marked latest. Settings'
# download links point at its stable URLs:
#
#   https://github.com/nexow-ai/nexow-desktop/releases/latest/download/Nexow-windows-x64.zip
#   https://github.com/nexow-ai/nexow-desktop/releases/latest/download/Nexow-macos-arm64.dmg
#   https://github.com/nexow-ai/nexow-desktop/releases/latest/download/Nexow-x86_64.AppImage
#
# The app is built for Windows only now (Tauri). macOS and Linux keep the last Qt builds,
# from LEGACY_TAG (desktop-v0.1.0): they are copied into the new release too, so their
# "latest" links keep working.
#
#   desktop/scripts/publish-public-release.sh desktop-v0.2.0
#
# Run from a machine where gh can read the private repo and write the public one: CI's
# GITHUB_TOKEN cannot write to another repo, and this keeps a cross-repo token out of CI.
# Re-running for the same tag replaces the files.
set -euo pipefail

TAG="${1:?usage: publish-public-release.sh desktop-vX.Y.Z}"
PRIVATE="${NEXOW_PRIVATE_REPO:-nexow-ai/nexow}"
PUBLIC="${NEXOW_PUBLIC_REPO:-nexow-ai/nexow-desktop}"
LEGACY_TAG="${NEXOW_LEGACY_TAG:-desktop-v0.1.0}"
VERSION="${TAG#desktop-v}"
WINDOWS=Nexow-windows-x64.zip
LEGACY=(Nexow-macos-arm64.dmg Nexow-x86_64.AppImage)

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

echo "downloading $WINDOWS from $TAG in $PRIVATE"
gh release download "$TAG" --repo "$PRIVATE" --pattern "$WINDOWS" --dir "$WORK"
[ -s "$WORK/$WINDOWS" ] || { echo "the $TAG release in $PRIVATE has no $WINDOWS" >&2; exit 1; }

FILES=("$WINDOWS")
if [ "$TAG" != "$LEGACY_TAG" ]; then
  for f in "${LEGACY[@]}"; do
    if gh release download "$LEGACY_TAG" --repo "$PUBLIC" --pattern "$f" --dir "$WORK" 2>/dev/null && [ -s "$WORK/$f" ]; then
      FILES+=("$f")
    else
      echo "warning: $LEGACY_TAG in $PUBLIC has no $f; its download link will break" >&2
    fi
  done
fi
(cd "$WORK" && sha256sum "${FILES[@]}" > SHA256SUMS.txt)

NOTES="$WORK/notes.md"
cat > "$NOTES" <<EOF
Nexow desktop ${VERSION}: the Nexow app in its own window.

**Windows 10/11 (64-bit):** unzip \`Nexow-windows-x64.zip\` and run \`Nexow.exe\`. It needs
nothing else (it uses the WebView2 that ships with Windows). This build is not signed yet:
if SmartScreen warns, choose **More info**, then **Run anyway**.

**macOS and Linux:** the files here are the previous app (${LEGACY_TAG#desktop-v}), unchanged.

\`SHA256SUMS.txt\` lists each file's checksum.
EOF

ASSETS=("${FILES[@]/#/$WORK/}" "$WORK/SHA256SUMS.txt")
if gh release view "$TAG" --repo "$PUBLIC" >/dev/null 2>&1; then
  echo "updating the existing $TAG release in $PUBLIC"
  gh release upload "$TAG" "${ASSETS[@]}" --repo "$PUBLIC" --clobber
  gh release edit "$TAG" --repo "$PUBLIC" --notes-file "$NOTES" --latest
else
  echo "creating the $TAG release in $PUBLIC"
  gh release create "$TAG" "${ASSETS[@]}" --repo "$PUBLIC" \
    --title "Nexow desktop ${VERSION}" --notes-file "$NOTES" --latest
fi

echo "published: https://github.com/${PUBLIC}/releases/tag/${TAG}"
for f in "${FILES[@]}"; do
  echo "  https://github.com/${PUBLIC}/releases/latest/download/${f}"
done
