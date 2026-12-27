#!/bin/sh
# Host unit tests for cortex/wan.js (node, or gjs when node is missing; set
# NODE=/path/to/node to choose), and for the ucode modules of the WAN/ISP rpcd (needs the
# OpenWrt host ucode, or UCODE; and python3 for the generator's names).
set -e
here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$(dirname "$here")")
top=$(cd "$pkg/../.." && pwd)
if [ -n "$NODE" ] || command -v node >/dev/null; then ${NODE:-node} "$here/run.js" "$@"
else (cd "$here" && gjs gjs-shim.js run.js "$@"); fi

UCODE=${UCODE:-$top/openwrt/staging_dir/hostpkg/bin/ucode}
[ -x "$UCODE" ] || UCODE=$(command -v ucode || true)
if [ -z "$UCODE" ] || ! command -v python3 >/dev/null; then echo "skip cortex.isp (no ucode or python3)"; exit 0; fi
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
python3 -I "$here/isp-names.py" "$top/tools/asn/gen-asn-names.py" >"$tmp/names.json"
SO=${UCODE_HOST:-$top/openwrt/staging_dir/hostpkg}/lib/ucode
"$UCODE" -S -L "$pkg/root/usr/share/ucode/*.uc" -L "$SO/*.so" "$here/isp.uc" "$pkg/root/usr/share/cortex/asn-words.txt" "$tmp/names.json"

# the rpcd plugins and the helper compile (uci and ubus are stubbed: the host has neither)
printf 'export function cursor() { return null; }\n' >"$tmp/uci.uc"
printf 'export function connect() { return null; }\n' >"$tmp/ubus.uc"
for f in "$pkg/root/usr/share/rpcd/ucode/cortex-isp.uc" "$pkg/root/usr/share/rpcd/ucode/cortex-wan.uc" "$pkg/root/usr/libexec/cortex-isp"; do
	"$UCODE" -S -L "$tmp/*.uc" -L "$pkg/root/usr/share/ucode/*.uc" -L "$SO/*.so" -c -o "$tmp/out.uc" "$f"
done
echo "ok   the WAN/ISP rpcd compile"

# a host that starts with - would be an option of dbclient (-J runs a program)
out=$(sh "$pkg/root/usr/libexec/cortex-upstream6" status -Jreboot root)
[ "$out" = 'error=invalid address' ] || { echo "FAIL cortex-upstream6: $out"; exit 1; }
grep -q 'match(host, /^\[A-Za-z0-9:\]\[' "$pkg/root/usr/share/rpcd/ucode/cortex-wan.uc" || { echo 'FAIL cortex-wan.uc: host may start with -'; exit 1; }
