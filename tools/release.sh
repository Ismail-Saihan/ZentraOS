#!/bin/bash
# Publishes a ZentraOS version to be tried: routers do not see it until
# tools/promote.sh VERSION.
#   tools/release.sh VERSION      (Git Bash on the build PC, gh signed in)
# First write the version's section in CHANGELOG.md and commit the changes.
set -euo pipefail
V=${1:?usage: release.sh VERSION}
SRC=$(cd "$(dirname "$0")/.." && pwd)
REPO=Ismail-Saihan/ZentraOS
OUT=$SRC/../../releases/$V
wslpath_of() { echo "$1" | sed -E 's|^/([a-z])/|/mnt/\1/|'; }

gh release view "v$V" -R $REPO >/dev/null 2>&1 && { echo "v$V is already released"; exit 1; }
# newer than what routers have, checked against it
PREV=$(gh release view -R $REPO --json tagName -q .tagName | sed 's/^v//')
[ "$(printf '%s\n%s\n' "$PREV" "$V" | sort -V | tail -1)" = "$V" ] && [ "$PREV" != "$V" ] || { echo "$V is not newer than $PREV"; exit 1; }
git -C "$SRC" fetch -q github tag "v$PREV"
mkdir -p "$OUT"
MSYS_NO_PATHCONV=1 wsl.exe -d Ubuntu --exec bash "$(wslpath_of "$SRC")/tools/release-build.sh" "$V" "$(wslpath_of "$(cd "$OUT" && pwd)")" "$PREV"

git -C "$SRC" push github main
cd "$OUT"
gh release create "v$V" -R $REPO --prerelease --target main --title "ZentraOS $V" --notes-file notes.md \
	"ZentraOS-$V-HX21-sysupgrade.itb" "ZentraOS-$V-HX21-packages.txt" version.json version.json.sig
echo "published for trial: https://github.com/$REPO/releases/tag/v$V"
echo "install releases/$V/ZentraOS-$V-HX21-sysupgrade.itb on your router, check it, then: tools/promote.sh $V"
