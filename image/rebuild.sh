#!/bin/bash
# Builds the ZentraOS packages from the last commit of this source tree with
# the SDK in ~/hx21/sdk, then the image (make-image.sh).
#   FAST=1 rebuild.sh   only our packages: what they need was built before
set -e
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
HERE=$(cd "$(dirname "$0")" && pwd)
SRC=$(dirname "$HERE")
FEED=~/hx21/sdk/feeds/cortex
PKGS="cortex-common zentra-cert luci-theme-cortex luci-app-cortex cortex-speedtest cortex-latency cortex-clientid cortex-chanai cortex-multiwan zentra-cloud"

# the committed state, not files still being edited
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
git -c safe.directory='*' -C "$SRC" bundle create -q "$T/src.bundle" HEAD
git -C $FEED fetch -q "$T/src.bundle" HEAD
git -C $FEED reset -q --hard FETCH_HEAD
git -C $FEED clean -fdq

cd ~/hx21/sdk
# a package that is new in the source
for p in $PKGS; do
	[ -e package/feeds/cortex/$p ] || { ./scripts/feeds update -i cortex && ./scripts/feeds install -p cortex $p && make defconfig; } >>../build.log 2>&1
	grep -q "^CONFIG_PACKAGE_$p=" .config || { echo "CONFIG_PACKAGE_$p=m" >> .config; make defconfig >>../build.log 2>&1; }
done
for p in $PKGS; do
	make "package/$p/clean" >/dev/null 2>&1
	make "package/$p/compile" ${FAST:+NO_DEPS=1} -j8 >>../build.log 2>&1 || { echo "$p FAILED, see ~/hx21/build.log"; exit 1; }
	echo "$p built"
done
[ -d ~/hx21/out ] && mv ~/hx21/out ~/hx21/out."$(date +%Y%m%d%H%M%S)"
rm -f ~/hx21/ib/packages/*cortex*.apk ~/hx21/ib/packages/zentra-cert*.apk ~/hx21/ib/packages/zentra-cloud*.apk
bash "$HERE/make-image.sh"
