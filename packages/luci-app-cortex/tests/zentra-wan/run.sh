#!/bin/sh
# Host tests of cortex.zentrawan (Dynamic DNS entries, log and lease parsing,
# the WiFi schedule) and of the zentra.wan rpcd plugin on a fake root, with
# fs, uci, ubus and system() stubbed; and of the .conf import and tunnel
# model of cortex/wg.js and the WiFi modes of cortex/radio.js (needs node).
set -e
here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$(dirname "$here")")
top=$(cd "$pkg/../.." && pwd)
if command -v "${NODE:-node}" >/dev/null 2>&1; then "${NODE:-node}" "$here/ui.js"; "${NODE:-node}" "$here/hold.js"; else echo "skip the UI modules (no node)"; fi
bash -n "$pkg/root/etc/init.d/zentra-wifi-schedule"
UCODE=${UCODE:-$top/openwrt/staging_dir/hostpkg/bin/ucode}
[ -x "$UCODE" ] || UCODE=$(command -v ucode || true)
if [ -z "$UCODE" ]; then echo "skip zentra.wan (no ucode)"; exit 0; fi
SO=${UCODE_HOST:-$top/openwrt/staging_dir/hostpkg}/lib/ucode
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/real" "$tmp/root"
ln -s "$SO/fs.so" "$tmp/real/realfs.so"
ZW_ROOT=$tmp/root "$UCODE" -L "$here/stubs/*.uc" -L "$tmp/real/*.so" -L "$pkg/root/usr/share/ucode/*.uc" \
	-L "$pkg/../cortex-common/files/lib/*.uc" -L "$SO/*.so" "$here/test.uc" \
	"$pkg/root/usr/share/rpcd/ucode/zentra-wan.uc" "$pkg/root/usr/libexec/zentra-wifi-schedule" "$pkg/root/usr/libexec/zentra-ddns"
