#!/bin/sh
# Policy Engine and CyberSecure tests. Needs node, and ucode with its fs module
# ($UCODE, $UCODE_HOST). FW4_ROOT: a root file system that has firewall4; with
# it, the sections the editors write go through the router's own compiler.
D=$(cd "$(dirname "$0")" && pwd); P=$D/../../..; rc=0
W=$(mktemp -d) || exit 1; export TMPDIR=$W
mkdir -p "$W/m/cortex"
cp "$P"/luci-app-cortex/root/usr/share/ucode/cortex/*.uc "$P"/cortex-common/files/lib/cortex/*.uc "$P"/cortex-multiwan/files/lib/cortex/*.uc "$W/m/cortex/"
SO="${UCODE_HOST:-/usr}/lib/ucode/*.so"
PLUGIN=$P/luci-app-cortex/root/usr/share/rpcd/ucode/zentra-sec.uc "${UCODE:-ucode}" -L "$W/m/*.uc" -L "$SO" "$D/test.uc" || rc=1

: "${FW4_ROOT:=/root/hx21/ib/build_dir/target-aarch64_cortex-a53_musl/root-mediatek}"
if [ -f "$FW4_ROOT/usr/share/ucode/fw4.uc" ]; then
	cp "$FW4_ROOT/usr/share/ucode/fw4.uc" "$D/mock/uci.uc" "$D/mock/ubus.uc" "$W/m/"
	export UCODE="${UCODE:-ucode}" FW4_DIR=$FW4_ROOT/usr/share/firewall4 FW4="-L $W/m/*.uc -L $SO $D/compile.uc"
fi
"${NODE:-node}" "$D/run.js" || rc=1
rm -r "$W"
exit $rc
