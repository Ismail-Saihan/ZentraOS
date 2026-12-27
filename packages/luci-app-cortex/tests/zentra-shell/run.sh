#!/bin/sh
# Host test of the frame: settings navigation, menu, links and wording of the
# pages the frame's owner keeps (needs node; skipped without it).
set -e
here=$(cd "$(dirname "$0")" && pwd)
if ! command -v node >/dev/null 2>&1; then echo "skip zentra-shell (no node)"; exit 0; fi
node "$here/test.js"
node --expose-internals "$here/html.js" "$here/../../htdocs" "$here/../../../luci-theme-cortex/htdocs/luci-static/resources"

echo "== traffic totals helper"
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT

# Save only holds a change: Unsaved Changes (cortex/apply.js) and the end of the first setup are all that applies
if grep -rnE "changes\.apply\(|set\.apply|safe\.run|admin/uci/apply" "$here/../../htdocs" --include=*.js | grep -vE "/cortex/apply\.js:|/view/cortex/setup\.js:"; then echo "FAIL a page applies by itself"; exit 1; fi

# /tmp is open to every program of the router, and this file becomes part of the pages
if grep -n "'/tmp/" "$here"/../../../luci-theme-cortex/ucode/template/themes/cortex/*.ut; then echo "FAIL a template keeps a file in /tmp"; exit 1; fi

# the image's own files are not part of a copy that holds the packages alone
I=${ZENTRA_IMAGE:-$here/../../../../image/files}/usr/share/ucode
if [ -f "$I/luci/logingate.uc" ]; then
	"${UCODE:-ucode}" -S -L "$I/*.uc" -L "${UCODE_HOST:-/usr}/lib/ucode/*.so" -D WORK="$T" "$here/logingate.uc"
else
	echo "skip the sign-in brake (no image/files here)"
fi
H=$here/../../root/usr/libexec/zentra-traffic
printf '#!/bin/sh\n[ "$2" = list ] && { printf "2026-11-01\\njunk;x\\n2026-12-01\\n"; exit 0; }\necho "$@"\n' > "$T/nlbw"
chmod +x "$T/nlbw"
is() { [ "$1" = "$2" ] || { echo "FAIL $3: got '$1', want '$2'"; exit 1; }; }
run() { ZENTRA_NLBW=$T/nlbw sh "$H" "$@" 2>/dev/null || echo refused; }
is "$(run periods)" '{ "periods": [ "2026-11-01", "2026-12-01" ] }' 'periods'
is "$(run download -g mac,proto,port -o -rx_bytes)" '-c json -g mac,proto,port -o -rx_bytes' 'download'
is "$(run download -t 2026-11-01)" '-c json -t 2026-11-01' 'one period'
is "$(run download -t 2026-11)" refused 'bad period'
is "$(run download -g 'mac;reboot')" refused 'bad column'
is "$(run download -t)" refused 'missing value'
is "$(run commit)" refused 'unknown command'

echo "== settings from 1.0"
M=$here/../../root/usr/libexec/zentra-migrate
mkdir -p "$T/r/etc/config" "$T/r/etc/crontabs" "$T/bin"
cp "$here/fake-uci" "$T/bin/uci"
chmod +x "$T/bin/uci"
for c in collectd luci luci_statistics cortex-update network; do : > "$T/r/etc/config/$c"; done
ln -s /var/etc/collectd.conf "$T/r/etc/collectd.conf"
printf '3 * * * * /usr/libexec/cortex-health\n4 4 * * * /usr/sbin/cortex-update check\n' > "$T/r/etc/crontabs/root"
printf 'collectd.globals=globals\ncollectd.globals.alt_config_file=/etc/collectd.conf\nluci.main=core\nluci.main.mediaurlbase=/luci-static/bootstrap\nluci.themes=internal\nluci.themes.Bootstrap=/luci-static/bootstrap\nluci.themes.BootstrapDark=/luci-static/bootstrap-dark\nluci.themes.Cortex=/luci-static/cortex\n' > "$T/uci"
migrate() { FAKE_UCI=$T/uci ZENTRA_ROOT=$T/r PATH=$T/bin:$PATH sh "$M"; }
migrate
is "$(grep -c '^commit' "$T/uci.log")" 3 'commits'
is "$(cat "$T/uci")" "$(printf 'collectd.globals=globals\nluci.main=core\nluci.themes=internal\nluci.themes.Cortex=/luci-static/cortex\ncollectd.globals.alt_config_file=/etc/cortex/collectd.conf\nluci.main.mediaurlbase=/luci-static/cortex')" 'settings'
is "$(ls "$T/r/etc/config" | tr '\n' ' ')" 'collectd luci network ' 'old configs gone, others kept'
is "$(cat "$T/r/etc/crontabs/root")" '3 * * * * /usr/libexec/cortex-health' 'scheduled jobs'
[ ! -L "$T/r/etc/collectd.conf" ] || { echo "FAIL old link still there"; exit 1; }
: > "$T/uci.log"
migrate
is "$(cat "$T/uci.log")" '' 'a second run writes nothing'

echo "== names and time servers of the base system"
p=openwrt.pool.ntp.org
printf "uhttpd.defaults=cert\nuhttpd.defaults.commonname=OpenWrt\nsystem.ntp.server=0.$p 1.$p 2.$p 3.$p\n" >> "$T/uci"
migrate
is "$(grep -E '^(uhttpd|system)' "$T/uci" | sort)" "$(printf 'uhttpd.defaults=cert\nuhttpd.defaults.commonname=ZentraOS\nuhttpd.defaults.organization=ZentraOS\nsystem.ntp.server=0.pool.ntp.org 1.pool.ntp.org 2.pool.ntp.org 3.pool.ntp.org\n' | sort)" 'names and servers'
: > "$T/uci.log"
migrate
is "$(cat "$T/uci.log")" '' 'and nothing the next time'
sed "s|^system.ntp.server=.*|system.ntp.server=0.$p 192.0.2.1|" "$T/uci" > "$T/uci.o" && mv "$T/uci.o" "$T/uci"
migrate
is "$(cat "$T/uci.log")" '' 'own time servers stay'

echo "== hardening of kept settings"
printf 'rpcd.adblock_fast_api=login\nadblock-fast.config=adblock-fast\nadblock-fast.config.download_allow_insecure=1\n' >> "$T/uci"
: > "$T/r/etc/config/adblock-fast"; : > "$T/r/etc/config/wireless"; : > "$T/r/etc/uhttpd.key"
chmod 644 "$T/r/etc/config/wireless" "$T/r/etc/uhttpd.key"
migrate
is "$(sed -n 's/^adblock-fast.config.download_allow_insecure=//p' "$T/uci")" 0 'lists need a valid certificate'
is "$(grep -c '^rpcd.adblock_fast_api' "$T/uci" || true)" 0 'unused login gone'
is "$(find "$T/r/etc/config" "$T/r/etc/uhttpd.key" -type f ! -perm 600)" '' 'settings only for root'
: > "$T/uci.log"
sed 's/^\(adblock-fast.config.download_allow_insecure\)=.*/\1=1/' "$T/uci" > "$T/uci.o" && mv "$T/uci.o" "$T/uci"
migrate
is "$(cat "$T/uci.log")" '' "the owner's later choice stays"
echo 'rpcd.adblock_fast_api=login' >> "$T/uci"
mkdir -p "$T/r/usr/share/rpcd/acl.d"; : > "$T/r/usr/share/rpcd/acl.d/adblock-fast-api.json"
migrate
is "$(cat "$T/uci.log")" '' 'a login that is in use stays'

echo "== block lists after the clock is set"
N=$here/../../root/etc/hotplug.d/ntp/40-cortex-filter
printf '#!/bin/sh\necho "$@" >> "%s/dl"\n' "$T" > "$T/adb"
printf '#!/bin/sh\ncat "%s/svc"\n' "$T" > "$T/bin/ubus"
printf '#!/bin/sh\ngrep -o "error[A-Z][A-Za-z]*" | head -1\n' > "$T/bin/jsonfilter"
printf '#!/bin/sh\n' > "$T/bin/sleep"
chmod +x "$T/adb" "$T/bin/ubus" "$T/bin/jsonfilter" "$T/bin/sleep"
sync() { rm -f "$T/dl"; (FAKE_UCI=$T/uci PATH=$T/bin:$PATH ACTION=$1 ADB=$T/adb MARK=$T/synced; export FAKE_UCI PATH ACTION ADB MARK; sh -c '. "$1"; wait' sh "$N"); cat "$T/dl" 2>/dev/null || true; }
echo 'adblock-fast.config.enabled=1' >> "$T/uci"
echo '{"adblock-fast":{"data":{"errors":[{"code":"errorDownloadingList"}]}}}' > "$T/svc"
is "$(sync unsync)" '' 'no time yet'
is "$(sync stratum)" dl 'failed lists are loaded again'
is "$(sync stratum)" '' 'once per start'
rm -f "$T/synced"; echo '{"adblock-fast":{"data":{"errors":[]}}}' > "$T/svc"
is "$(sync step)" '' 'lists that loaded are left alone'

echo "== shipped scripts lose their comments, nothing else"
if command -v perl >/dev/null 2>&1; then
	pkg=$here/../..
	mkdir "$T/js"
	(cd "$pkg/htdocs" && tar cf - $(find . -name '*.js')) | tar xf - -C "$T/js"
	# the command of the package's Makefile
	strip=$(sed -n "s/.*-name '\*\.js' .* perl -0777 -i -pe '\(.*\)'.*/\1/p" "$pkg/Makefile" | sed 's/\$\$/$/g')
	[ -n "$strip" ] || { echo "FAIL no strip command in the Makefile"; exit 1; }
	find "$T/js" -name '*.js' -print0 | xargs -0 perl -0777 -i -pe "$strip"
	node --expose-internals "$here/strip.js" "$pkg/htdocs" "$T/js"
fi
echo "ok"

# a program that a service starts and leaves behind keeps the service's lock
# (1000, /lib/functions/procd.sh): every later change of settings waits for it
kept=$(grep -nE '(^|[^&])&[[:space:]]*$' "$(dirname "$0")"/../../root/etc/init.d/* "$(dirname "$0")"/../../../cortex-*/files/etc/init.d/* 2>/dev/null | grep -v '1000>&-' || true)
[ -z "$kept" ] || { echo "FAIL these keep the lock of their service: $kept"; exit 1; }
echo "ok   services let go of their lock"
