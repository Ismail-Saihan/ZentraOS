#!/bin/sh
# Equality check: the mark bits of the VPNs. The page hands them out
# (wgtun.js), the firewall carries them over to replies (vpn-marks.nft) and
# WAN Mode leaves them alone (multiwan.uc).
top=${1:?usage: ovpn.sh TOP}
app=$top/packages/luci-app-cortex
set -- $(sed -n 's/^const MARK0 = \([0-9]*\), MARKS = \([0-9]*\);.*/\1 \2/p' "$app/htdocs/luci-static/resources/cortex/wgtun.js")
[ $# = 2 ] || { echo "MARK0 and MARKS not found in wgtun.js"; exit 1; }
want=$(( ((1 << $2) - 1) << $1 )); fail=0
wan=$(sed -n 's/^export const VPN_MASK = \(0x[0-9a-f]*\);.*/\1/p' "$top/packages/cortex-multiwan/files/lib/cortex/multiwan.uc")
[ $((${wan:-0})) = $want ] || { echo "VPN marks differ: wgtun.js $want, multiwan.uc $((${wan:-0}))"; fail=1; }
nft=$app/root/usr/share/cortex/vpn-marks.nft; i=$1
while [ $i -lt $(($1 + $2)) ]; do
	[ "$(grep -cw "$(printf '0x%x' $((1 << i)))" "$nft")" = 2 ] || { echo "vpn-marks.nft lacks bit $i"; fail=1; }
	i=$((i + 1))
done
grep -q "$(printf '0x%08x' $((0xffffffff ^ want)))" "$nft" || { echo "vpn-marks.nft clears other bits"; fail=1; }
exit $fail
