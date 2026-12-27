#!/bin/bash
# Publishes a ZentraOS version. Routers offer it from then on.
#   tools/release.sh VERSION      (Git Bash on the build PC, gh signed in)
# First write the version's section in CHANGELOG.md and commit the changes.
set -euo pipefail
V=${1:?usage: release.sh VERSION}
SRC=$(cd "$(dirname "$0")/.." && pwd)
REPO=Ismail-Saihan/ZentraOS
OUT=$SRC/../../releases/$V
wslpath_of() { echo "$1" | sed -E 's|^/([a-z])/|/mnt/\1/|'; }

git -C "$SRC" diff --quiet && git -C "$SRC" diff --cached --quiet || { echo "commit your changes first"; exit 1; }
gh release view "v$V" -R $REPO >/dev/null 2>&1 && { echo "v$V is already released"; exit 1; }
mkdir -p "$OUT"
MSYS_NO_PATHCONV=1 wsl.exe -d Ubuntu --exec bash "$(wslpath_of "$SRC")/tools/release-build.sh" "$V" "$(wslpath_of "$(cd "$OUT" && pwd)")"

git -C "$SRC" push origin main
cd "$OUT"
gh release create "v$V" -R $REPO --target main --title "ZentraOS $V" --notes-file notes.md \
	"ZentraOS-$V-HX21-sysupgrade.itb" "ZentraOS-$V-HX21-packages.txt" version.json version.json.sig
echo "released: https://github.com/$REPO/releases/tag/v$V"
