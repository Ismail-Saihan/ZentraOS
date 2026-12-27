#!/bin/sh
# Host tests of cortex.ovpn (uploaded .ovpn files, OpenVPN's configurations,
# what a connection announces, failure reasons) and cortex.igd, and the
# syntax of the netifd protocol and its service. The page's side is in
# tests/zentra-wan/ui.js. OPENVPN=/path: also lets that program read them.
set -e
here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$(dirname "$here")")
top=$(cd "$pkg/../.." && pwd)
sh -n "$pkg/root/lib/netifd/proto/openvpn.sh"
bash -n "$pkg/root/etc/init.d/zentra-vpn"
# netifd only sees a change of options the protocol declares (cortex_keep is
# left out on purpose: the timer reads it, the tunnel need not start again)
for o in $(sed -n "s/.*s\.\(cortex_[a-z_]*\).*/\1/p" "$pkg/root/usr/share/ucode/cortex/ovpn.uc" | sort -u); do
	case $o in cortex_time*|cortex_ip|cortex_keep) continue ;; esac
	grep -q "[ ']$o\b" "$pkg/root/lib/netifd/proto/openvpn.sh" || { echo "FAIL $o is not declared in proto/openvpn.sh"; exit 1; }
done
# bad packets from the Internet fill the log: it stops at 1 MB, OpenVPN does not
tmp=$(mktemp -d)
printf '#!/bin/sh\ndd if=/dev/zero bs=65536 count=64 2>/dev/null >> %s/log\necho "$2" > %s/alive\n' "$tmp" "$tmp" > "$tmp/openvpn"
chmod +x "$tmp/openvpn"
sed "s#/usr/libexec/zentra-ovpn#true#; s#/usr/sbin/openvpn#$tmp/openvpn#" "$pkg/root/lib/netifd/proto/openvpn.sh" > "$tmp/proto.sh"
(INCLUDE_ONLY=1; . "$tmp/proto.sh"; proto_run_command() { shift; "$@"; }; proto_openvpn_setup office) || true
size=$(wc -c < "$tmp/log")
[ "$size" -le 1048576 ] && [ "$(cat "$tmp/alive")" = /var/run/zentra-ovpn/office/conf ] || { echo "FAIL the log of OpenVPN is not limited ($size bytes)"; exit 1; }
rm -r "$tmp"
UCODE=${UCODE:-$top/openwrt/staging_dir/hostpkg/bin/ucode}
[ -x "$UCODE" ] || UCODE=$(command -v ucode || true)
if [ -z "$UCODE" ]; then echo "skip cortex.ovpn (no ucode)"; exit 0; fi
SO=${UCODE_HOST:-$top/openwrt/staging_dir/hostpkg}/lib/ucode
"$UCODE" -L "$pkg/root/usr/share/ucode/*.uc" -L "$pkg/../cortex-common/files/lib/*.uc" -L "$SO/*.so" "$here/test.uc"
# what waits for Apply Changes: in a directory of its own instead of the router's
tmp=$(mktemp -d); mkdir "$tmp/lib" "$tmp/lib/cortex" "$tmp/stubs"
cp "$here/files/uci.uc" "$here/stubs/ubus.uc" "$tmp/stubs/"
sed "s#'/etc/openvpn/zentra'#'$tmp/files'#; s#'/var/run/zentra-ovpn'#'$tmp/run'#; s#'/usr/libexec/zentra-ovpn'#'true'#" "$pkg/root/usr/share/ucode/cortex/ovpn.uc" > "$tmp/lib/cortex/ovpn.uc"
sed "s#mkdir('/etc/openvpn', 0755); ##" "$pkg/root/usr/share/rpcd/ucode/zentra-vpn.uc" > "$tmp/plugin.uc"
sed "s#mkdir('/etc/openvpn', 0755); ##" "$pkg/root/usr/libexec/zentra-ovpn" > "$tmp/ovpn"
MOCK="$tmp" UCODE_BIN="$UCODE" "$UCODE" -L "$tmp/stubs/*.uc" -L "$tmp/lib/*.uc" -L "$pkg/root/usr/share/ucode/*.uc" -L "$pkg/../cortex-common/files/lib/*.uc" -L "$SO/*.so" "$here/files/test.uc" \
	-L "$tmp/stubs/*.uc" -L "$tmp/lib/*.uc" -L "$pkg/root/usr/share/ucode/*.uc" -L "$pkg/../cortex-common/files/lib/*.uc" -L "$SO/*.so"
rm -r "$tmp"
# the programs that only run on the router: do they compile (uci and ubus: stand-ins)
for f in root/usr/libexec/zentra-ovpn root/usr/share/rpcd/ucode/zentra-vpn.uc; do
	"$UCODE" -L "$here/stubs/*.uc" -L "$pkg/root/usr/share/ucode/*.uc" -L "$pkg/../cortex-common/files/lib/*.uc" -L "$SO/*.so" -c -o /dev/null "$pkg/$f" || { echo "FAIL $f does not compile"; exit 1; }
done
