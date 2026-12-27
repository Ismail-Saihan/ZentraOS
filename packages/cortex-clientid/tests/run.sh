#!/bin/sh
# Host-side unit tests: parsers (DHCP, DNS/mDNS, NetBIOS), OUI table and
# classifier. Uses the OpenWrt host ucode unless UCODE is set.
set -e
here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$here")
top=$(cd "$pkg/../.." && pwd)
UCODE=${UCODE:-$top/openwrt/staging_dir/hostpkg/bin/ucode}
[ -x "$UCODE" ] || UCODE=$(command -v ucode)

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# pack the vendored table the way the package build does
python3 "$pkg/tools/update-oui.py" --pack "$pkg/data/oui.tsv" -o "$tmp/oui.gz"
printf 'OUI pack: %s bytes\n' "$(wc -c < "$tmp/oui.gz")"

OUI_PACK="$tmp/oui.gz" "$UCODE" -S -L "$pkg/files/lib/*.uc" "$here/test.uc"

# made-up addresses on the LAN: the collector's own functions, run on their own
{
	echo "import { normmac } from 'cortex.clientid.wire';"
	echo "let clients = {}, ip2mac = {}, own_macs = {}, nb_by_ip = {}, persist_dirty; const cfg = { max_clients: 64 };"
	echo "const lookup_vendor = () => null, changed = () => null, mark_out = () => null, in_subnet = () => true, set_nb = () => null;"
	sed -n '/^function evict/,/^}/p; /^const NEW_MAX/,/^let new_left/p; /^function touch/,/^}/p; /^const PARSE_S/,/^let parse_at/p; /^function may_parse/,/^}/p' "$pkg/files/cortex-clientid.uc"
	cat "$here/flood.uc"
} > "$tmp/flood.uc"
"$UCODE" -S -L "$pkg/files/lib/*.uc" "$tmp/flood.uc"
