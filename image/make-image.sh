#!/bin/bash
# Builds the ZentraOS image with the OpenWrt image builder in ~/hx21/ib, from
# the packages already built in ~/hx21/sdk (rebuild.sh does both).
#   make-image.sh [package list]     default: base-packages.txt next to this file
set -e
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
HERE=$(cd "$(dirname "$0")" && pwd)
LIST=$(realpath "${1:-$HERE/base-packages.txt}"); [ -s "$LIST" ] || { echo "package list missing"; exit 1; }
OUT=$HOME/hx21/out

# comments and versions out; "-name" packages apart
ALL=$(tr -d '\r' < "$LIST" | sed 's/#.*//; s/[=~<>].*//; s/[[:space:]]//g' | grep -vxE 'kernel|libc|')
WANT=$(echo "$ALL" | grep -v '^-' | sort -u | tr '\n' ' ')
DROP=$(echo "$ALL" | sed -n 's/^-//p' | tr '\n' ' ')
MINUS=$(for p in $DROP; do printf -- '-%s ' "$p"; done)

# the added files, with the rights they need (a Windows folder has none)
F=$(mktemp -d); trap 'rm -rf "$F"' EXIT
cp -r "$HERE/files/." "$F/"
if grep -rlI "$(printf '\r')" "$F"; then echo "the files above have Windows line ends"; exit 1; fi
find "$F" -type d -exec chmod 755 {} +
find "$F" -type f -exec chmod 644 {} +
chmod 755 "$F"/etc/uci-defaults/*

cd ~/hx21/ib
cp ../sdk/bin/packages/aarch64_cortex-a53/cortex/*.apk ../sdk/bin/targets/mediatek/filogic/packages/kmod-cortex*.apk packages/
make image PROFILE=imou_hx21 PACKAGES="$WANT $MINUS" BIN_DIR="$OUT" FILES="$F" > ../image.log 2>&1 || { tail -30 ../image.log; exit 1; }

cd "$OUT"; ls -l; grep -E "cortex|^kernel " ./*.manifest; wc -l ./*.manifest
awk '{print $1}' ./*.manifest > "$F/have"
bad=0
# a library is listed with its version date, e.g. libustream-mbedtls20201210
for p in $WANT; do grep -qxE "$p(20[0-9]{6})?" "$F/have" || { echo "MISSING: $p"; bad=1; }; done
for p in $DROP; do grep -qxF "$p" "$F/have" && { echo "STILL IN: $p"; bad=1; }; done
# files/usr/lib/os-release and files/etc/openwrt_release name the base system's
# build for apk and sysupgrade: they have to follow the image builder
rev=$(sed -n "s/^DISTRIB_REVISION='\(.*\)'/\1/p" "$HERE/files/etc/openwrt_release")
grep -q "\"version_code\": *\"$rev\"" profiles.json || { echo "BASE SYSTEM IS NOT $rev: correct files/etc/openwrt_release and files/usr/lib/os-release"; bad=1; }
# no stock pages: only our own app and theme
if grep -E '^luci(-app-|-mod-|-theme-|-light|-ssl|$)|attendedsysupgrade|^owut$' "$F/have" | grep -vxE 'luci-(app|theme)-cortex'; then
	echo "STOCK PAGES IN THE IMAGE (above)"; bad=1
fi
[ $bad = 0 ] && echo "ALL REQUESTED PACKAGES PRESENT" || exit 1
