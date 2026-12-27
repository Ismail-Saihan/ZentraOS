#!/bin/sh
# Host tests of the System pages' router side: the checks (zentra.system),
# the light rules (zentra.lights), the plugin over a made-up root, the job
# runner, and the schedule fields of schedule.js. Needs the host ucode;
# the last part needs node.
set -e
here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$(dirname "$here")")
top=$(cd "$pkg/../.." && pwd)
common=$top/packages/cortex-common/files/lib
UCODE=${UCODE:-$top/openwrt/staging_dir/hostpkg/bin/ucode}
[ -x "$UCODE" ] || UCODE=$(command -v ucode || true)
if [ -z "$UCODE" ]; then echo "skip zentra-system (no ucode)"; exit 0; fi
SO=${UCODE_HOST:-$top/openwrt/staging_dir/hostpkg}/lib/ucode
tmp=$(mktemp -d)
trap 'rm -rf "${tmp:?}"' EXIT
mkdir -p "$tmp/real" "$tmp/root/etc/dropbear" "$tmp/root/etc/crontabs" "$tmp/root/etc/init.d" "$tmp/root/var/lock" "$tmp/root/var/run/zentra-job" "$tmp/root/tmp" "$tmp/root/proc" "$tmp/root/dev"
ln -s "$SO/fs.so" "$tmp/real/realfs.so"
rc=0

"$UCODE" -S -L "$pkg/root/usr/share/ucode/*.uc" "$here/checks.uc" || rc=1

ZT_ROOT=$tmp/root "$UCODE" -S -L "$here/stubs/*.uc" -L "$tmp/real/*.so" -L "$pkg/root/usr/share/ucode/*.uc" -L "$common/*.uc" -L "$SO/*.so" \
	"$here/plugin.uc" "$pkg/root/usr/share/rpcd/ucode/zentra-system.uc" || rc=1

# programs that need router-only modules: at least they compile
for f in usr/sbin/cortex-led usr/libexec/zentra-system usr/libexec/zentra-tasks; do
	"$UCODE" -S -L "$here/stubs/*.uc" -L "$tmp/real/*.so" -L "$pkg/root/usr/share/ucode/*.uc" -L "$common/*.uc" -L "$SO/*.so" -c -o /dev/null "$pkg/root/$f" || { echo "FAIL compile $f"; rc=1; }
done
for f in usr/libexec/zentra-job usr/libexec/zentra-task etc/init.d/cortex-led etc/init.d/cortex-tasks etc/rc.button/BTN_9; do
	sh -n "$pkg/root/$f" || { echo "FAIL syntax $f"; rc=1; }
done

# nothing root reads back may lie in /tmp under a fixed name, but the held uploads (renamed there)
if grep -nE "'/tmp/|\`/tmp/" "$pkg/root/usr/libexec/zentra-system" "$pkg/root/usr/share/rpcd/ucode/zentra-net.uc"; then echo "FAIL a file in /tmp"; rc=1; fi

# who may ask without a sign-in: never session.login; signed-in pages may ask session.access
"$UCODE" -S -L "$SO/*.so" "$here/acl.uc" "$pkg/root/usr/share/rpcd/acl.d" "$top/image/files/usr/share/rpcd/acl.d" || rc=1

# the job runner: output, exit code, stop, time limit
ZENTRA_JOBS=$tmp/jobs
export ZENTRA_JOBS
job=$pkg/root/usr/libexec/zentra-job
chmod +x "$job" 2>/dev/null || true
ends() { # ID WANT: the exit code, within 8 s
	n=0
	while [ ! -e "$ZENTRA_JOBS/$1.rc" ] && [ $n -lt 80 ]; do sleep 0.1; n=$((n + 1)); done
	got=$(cat "$ZENTRA_JOBS/$1.rc" 2>/dev/null || echo none)
	[ "$got" = "$2" ] || { echo "FAIL job $1: $got, not $2"; rc=1; }
	[ ! -e "$ZENTRA_JOBS/$1.pid" ] || { echo "FAIL job $1: pid file left"; rc=1; }
}
"$job" run diag-1 20 sh -c 'echo "$1"; exit 3' x 'a b;c $(id)'
ends diag-1 3
[ "$(cat "$ZENTRA_JOBS/diag-1.out")" = 'a b;c $(id)' ] || { echo "FAIL job argument"; rc=1; }
"$job" run diag-2 1 sleep 30
ends diag-2 124
"$job" run diag-3 20 sleep 30
sleep 0.5
"$job" stop diag-3
ends diag-3 143

if command -v node >/dev/null 2>&1; then
	node "$here/schedule.js" "$pkg/htdocs/luci-static/resources/view/cortex/set/schedule.js" || rc=1
	node "$here/hold.js" || rc=1
else
	echo "skip schedule.js (no node)"
fi
[ $rc = 0 ] && echo "zentra-system: ok"
exit $rc
