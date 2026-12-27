#!/bin/bash
# Release, part 1 (in WSL): version numbers, tests, commit, image, signature.
#   release-build.sh VERSION OUTDIR
# The signing key never leaves ~/hx21/keys. tools/release.sh runs this.
set -euo pipefail
V=$1 OUT=$2
SRC=$(cd "$(dirname "$0")/.." && pwd)
KEY=${ZENTRA_KEY:-/root/hx21/keys/zentra-update.sec}
USIGN=/root/hx21/sdk/staging_dir/host/bin/usign
cd "$SRC"

[[ $V =~ ^[0-9]+(\.[0-9]+){1,2}$ ]] || { echo "not a version: $V"; exit 1; }
[ -s "$KEY" ] || { echo "signing key missing: $KEY"; exit 1; }
python3 tools/make-manifest.py --notes CHANGELOG.md "$V" >/dev/null
[ -z "$(git status --porcelain)" ] || { echo "commit your changes first"; git status --short; exit 1; }
[ "$(git branch --show-current)" = main ] || { echo "release from the branch main"; exit 1; }

# the one version number, everywhere it is written
T=packages/luci-theme-cortex
echo "ZentraOS $V" > $T/root/usr/share/cortex/release
sed -i "s/^DISTRIB_DESCRIPTION=.*/DISTRIB_DESCRIPTION='ZentraOS $V'/" image/files/etc/openwrt_release
sed -i "s/^VERSION=.*/VERSION=\"$V\"/; s/^PRETTY_NAME=.*/PRETTY_NAME=\"ZentraOS $V\"/; s/^OPENWRT_RELEASE=.*/OPENWRT_RELEASE=\"ZentraOS $V\"/" image/files/usr/lib/os-release
sed -i "s/Z E N T R A O S .*/Z E N T R A O S   $V/" image/files/etc/banner
sed -i "s/^PKG_VERSION:=.*/PKG_VERSION:=$V/" packages/luci-app-cortex/Makefile $T/Makefile

echo "testing"
for run in "" app-ssot; do
	r=$(bash "$SRC/../test.sh" "$(basename "$SRC")" $run)
	echo "$r" | grep -v "^ok" || true
	if echo "$r" | grep -q "^FAIL"; then echo "tests failed: nothing released"; exit 1; fi
done

git add -A
git diff --cached --quiet || git commit -q -m "ZentraOS $V" -m "Co-Authored-By: Claude Sonnet 5.6 <noreply@anthropic.com>"

echo "building"
FAST=1 bash image/rebuild.sh > /root/hx21/release.log 2>&1 || { tail -30 /root/hx21/release.log; exit 1; }
I=$(ls /root/hx21/out/*sysupgrade.itb)

mkdir -p "$OUT"
NAME=ZentraOS-$V-HX21-sysupgrade.itb
cp "$I" "$OUT/$NAME"
cp /root/hx21/out/*.manifest "$OUT/ZentraOS-$V-HX21-packages.txt"
python3 tools/make-manifest.py CHANGELOG.md "$V" "$OUT/$NAME" "$OUT/version.json"
python3 tools/make-manifest.py --notes CHANGELOG.md "$V" > "$OUT/notes.md"
$USIGN -S -m "$OUT/version.json" -s "$KEY" -x "$OUT/version.json.sig"
$USIGN -V -q -m "$OUT/version.json" -p packages/luci-app-cortex/root/usr/share/zentra/update.pub -x "$OUT/version.json.sig" ||
	{ echo "the signature does not fit the key in the image"; exit 1; }
echo "built $OUT/$NAME"
