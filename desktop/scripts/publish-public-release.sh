#!/usr/bin/env bash
# Publishes a desktop release where visitors download it: copies the files of the
# internal release TAG (made by .github/workflows/desktop.yml in the private repo) to a
# release of the public downloads repo, nexow-ai/nexow-desktop, marked latest. Settings'
# download links point at its stable URLs:
#
#   https://github.com/nexow-ai/nexow-desktop/releases/latest/download/Nexow-x86_64.AppImage
#   https://github.com/nexow-ai/nexow-desktop/releases/latest/download/Nexow-macos-arm64.dmg
#   https://github.com/nexow-ai/nexow-desktop/releases/latest/download/Nexow-windows-x64.zip
#
#   desktop/scripts/publish-public-release.sh desktop-v0.1.0
#
# Run from a machine where gh can read the private repo and write the public one: CI's
# GITHUB_TOKEN cannot write to another repo, and this keeps a cross-repo token out of CI.
# Re-running for the same tag replaces the files.
set -euo pipefail

TAG="${1:?usage: publish-public-release.sh desktop-vX.Y.Z}"
PRIVATE="${NEXOW_PRIVATE_REPO:-nexow-ai/nexow}"
PUBLIC="${NEXOW_PUBLIC_REPO:-nexow-ai/nexow-desktop}"
VERSION="${TAG#desktop-v}"
FILES=(Nexow-x86_64.AppImage Nexow-macos-arm64.dmg Nexow-windows-x64.zip)

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

echo "downloading $TAG from $PRIVATE"
gh release download "$TAG" --repo "$PRIVATE" --dir "$WORK"
for f in "${FILES[@]}"; do
  [ -s "$WORK/$f" ] || { echo "the $TAG release in $PRIVATE has no $f" >&2; exit 1; }
done
(cd "$WORK" && sha256sum "${FILES[@]}" > SHA256SUMS.txt)

NOTES="$WORK/notes.md"
cat > "$NOTES" <<EOF
Nexow desktop ${VERSION}: the Nexow app in its own window.

**Linux (x86_64):** download \`Nexow-x86_64.AppImage\`, make it executable
(\`chmod +x Nexow-x86_64.AppImage\`) and run it. Nothing else to install.

**macOS (Apple Silicon):** open \`Nexow-macos-arm64.dmg\` and drag Nexow to Applications.
This build is not signed yet: the first time, right-click Nexow and choose **Open**.

**Windows (64-bit):** unzip \`Nexow-windows-x64.zip\` and run \`Nexow.exe\`. This build is
not signed yet: if SmartScreen warns, choose **More info**, then **Run anyway**.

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
