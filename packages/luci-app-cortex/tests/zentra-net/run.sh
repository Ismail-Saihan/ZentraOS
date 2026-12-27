#!/bin/sh
# Host tests of the network area: safe apply's state machine (cortex.safeapply),
# and the page logic of safe apply, DHCP & DNS, networks and ports (needs node).
set -e
here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$(dirname "$here")")
UCODE=${UCODE:-$(command -v ucode)}
w=$(mktemp -d "${TMPDIR:-/tmp}/zentra-net.XXXXXX")
"$UCODE" -S -L "$pkg/root/usr/share/ucode/*.uc" -D WORK="$w" "$here/safeapply.uc"
if command -v node >/dev/null 2>&1; then
	node "$here/ui.js" "$pkg/htdocs/luci-static/resources"
else
	echo "skip the page logic (no node)"
fi
