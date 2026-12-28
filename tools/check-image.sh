#!/bin/bash
# Release gate, run on the files of the built image (not on the source): an
# image a router could not be reached or updated on is never published.
#   check-image.sh ROOTFS VERSION IMAGE
R=$1 V=$2 I=$3
SRC=$(cd "$(dirname "$0")/.." && pwd)
bad=0
no() { echo "IMAGE: $*"; bad=1; }

# the network, the pages, and everything the next update needs
for f in sbin/netifd sbin/rpcd usr/sbin/uhttpd usr/sbin/dnsmasq sbin/fw4 usr/sbin/dropbear etc/board.d/02_network \
	www/index.html usr/share/rpcd/ucode/zentra-update.uc usr/share/rpcd/acl.d/zentra-update.json \
	usr/share/ucode/zentra/update.uc usr/share/ucode/zentra/system.uc usr/share/ucode/cortex/safeapply.uc \
	usr/libexec/zentra-update usr/libexec/zentra-system usr/libexec/zentra-job usr/libexec/validate_firmware_image \
	usr/sbin/zentra-cloud-link usr/libexec/zentra-cloud-rpc etc/config/zentra-cloud \
	usr/bin/curl usr/bin/usign usr/bin/fwtool etc/ssl/certs/ca-certificates.crt \
	sbin/sysupgrade lib/upgrade/platform.sh usr/sbin/fitblk usr/sbin/ubiupdatevol usr/share/zentra/update.pub \
	www/luci-static/resources/cortex/update.js www/luci-static/resources/view/cortex/dashboard.js; do
	[ -e "$R/$f" ] || [ -L "$R/$f" ] || no "missing: $f"
done
for s in network dnsmasq firewall dropbear rpcd uhttpd cron zentra-update zentra-cloud; do
	ls "$R"/etc/rc.d/S??"$s" >/dev/null 2>&1 || no "not started at boot: $s"
done
for f in "$R"/etc/init.d/* "$R"/usr/libexec/zentra-* "$R"/sbin/sysupgrade; do
	[ -x "$f" ] || no "not executable: ${f#"$R"/}"
	if head -1 "$f" | grep -qE '^#!/bin/(a?sh)( |$)'; then bash -n "$f" 2>/dev/null || no "shell error: ${f#"$R"/}"; fi
done
[ "$(cat "$R/usr/share/cortex/release" 2>/dev/null)" = "ZentraOS $V" ] || no "does not say ZentraOS $V"
cmp -s "$R/usr/share/zentra/update.pub" "$SRC/packages/luci-app-cortex/root/usr/share/zentra/update.pub" || no "another update key than the source"
# held in the router's memory while it installs
size=$(stat -c %s "$I"); [ "$size" -lt 31457280 ] || no "too large: $size bytes"

[ $bad = 0 ] && echo "image checks passed" || exit 1
