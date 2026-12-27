#!/bin/sh
# Host tests of online updates: zentra.update, and the real zentra-update
# script against a folder as server, a stand-in for the flasher and real
# signatures. USIGN=/path/to/usign (the SDK's is used when there is one).
set -e
here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$(dirname "$here")")
UCODE=${UCODE:-ucode}
USIGN=${USIGN:-/root/hx21/sdk/staging_dir/host/bin/usign}
[ -x "$USIGN" ] || { echo "FAIL no usign: set USIGN"; exit 1; }
bash -n "$pkg/root/etc/init.d/zentra-update"
t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
mkdir -p "$t/server" "$t/stubs" "$t/run"
# uci over a folder of one-option files
cat > "$t/stubs/uci.uc" <<'EOF'
import * as fs from 'fs';
const f = (k) => `${getenv('T')}/uci.${k}`;
export function cursor() { return {
	get: (c, s, o) => { const v = fs.readfile(f(o)); return v == null ? null : trim(v); },
	set: (c, s, o, v) => o != null && fs.writefile(f(o), v),
	commit: () => true
}; };
EOF
printf '#!/bin/sh\necho "$@" >> "$T/runner"\n' > "$t/runner.sh"; chmod +x "$t/runner.sh"
cp "$here/curl" "$here/helper" "$t/"; chmod +x "$t/curl" "$t/helper"

"$USIGN" -G -s "$t/key.sec" -p "$t/key.pub" -c test
"$USIGN" -G -s "$t/other.sec" -p "$t/other.pub" -c other
echo 'ZentraOS 2.3.1' > "$t/release"
printf 'MemAvailable:     100000 kB\n' > "$t/meminfo"
echo '7200.00 100.00' > "$t/uptime"
head -c 1000000 /dev/zero > "$t/server/ZentraOS-2.4-HX21-sysupgrade.itb"
sum=$(sha256sum "$t/server/ZentraOS-2.4-HX21-sysupgrade.itb" | cut -d' ' -f1)

# publish VERSION SHA256 KEY
publish() {
	printf '{"version":"%s","date":"%s","board":"imou,hx21","file":"ZentraOS-%s-HX21-sysupgrade.itb","size":1000000,"sha256":"%s","notes":{"New":["A thing"]}}' \
		"$1" "${DATE:-2026-01-01}" "$1" "$2" > "$t/server/version.json"
	"$USIGN" -S -m "$t/server/version.json" -s "$t/$3.sec" -x "$t/server/version.json.sig"
}
zu() {
	ZU_DIR="$t/run" ZU_UPTIME="$t/uptime" ZU_PENDING="$t/apply" ZU_HELD="$t/rpcd/uci-*/*" ZU_RUNNER="$t/runner.sh" ZU_HOUR="${HOUR:-3}" ZU_PUB="$t/key.pub" ZU_CURL="$t/curl" ZU_USIGN="$USIGN" ZU_HELPER="$t/helper" ZU_CRON=true \
	ZU_IMAGE="$t/firmware.bin" ZU_JOBS="$t/jobs" ZU_RELEASE="$t/release" ZU_MEMINFO="$t/meminfo" SERVER="$t/server" T="$t" \
	"$UCODE" -S -L "$t/stubs" -L "$pkg/root/usr/share/ucode" "$pkg/root/usr/libexec/zentra-update" "$@"
}
ok() { if eval "$2"; then pass=$((pass+1)); else echo "FAIL $1"; cat "$t"/run/*.json 2>/dev/null; echo; fail=1; fi; }
has() { grep -q "$2" "$t/run/$1.json"; }
pass=0; fail=0

publish 2.4 "$sum" key
ok 'check: a signed release is noted' 'zu check && has status "\"version\": *\"2.4\"" && has status "releases/download/v2.4/"'
publish 2.5 "$sum" other
ok 'check: a foreign signature is refused' '! zu check && has status "\"error\": *\"signature\""'
ok 'check: what was found before stays' 'has status "\"version\": *\"2.4\""'
publish 2.4 "$sum" key
sed -i 's/A thing/Changed/' "$t/server/version.json"
ok 'check: a changed file is refused' '! zu check && has status signature'

publish 2.4 "$sum" key
ok 'install: flashes the checked image, settings kept' 'zu install 2.4 && grep -q "^flash $sum keep$" "$t/flashed" && has progress "\"phase\": *\"install\""'
ok 'install: stays locked until the restart' '[ -f "$t/run/busy" ]'
ok 'install: not twice' 'rm -f "$t/flashed"; ! zu install 2.4 && [ ! -f "$t/flashed" ]'
rm -f "$t/run/busy"
refused() { rm -f "$t/flashed" "$t/firmware.bin"; ! zu install "$1" && has progress "\"error\": *\"$2\"" && [ ! -f "$t/flashed" ] && [ ! -f "$t/run/busy" ]; }
ok 'install: not the offered version' 'refused 2.5 changed'
publish 2.3 "$sum" key
ok 'install: never an older version' 'refused 2.3 changed'
publish 2.4 "$(printf '0%.0s' $(seq 64))" key
ok 'install: another image than signed' 'refused 2.4 image'
publish 2.4 "$sum" other
ok 'install: foreign signature' 'refused 2.4 signature'
publish 2.4 "$sum" key
printf 'MemAvailable:     1000 kB\n' > "$t/meminfo"
ok 'install: too little memory' 'refused 2.4 memory'
printf 'MemAvailable:     100000 kB\n' > "$t/meminfo"
mv "$t/server/ZentraOS-2.4-HX21-sysupgrade.itb" "$t/away"
ok 'install: broken download' 'refused 2.4 download'

# automatic installing: only when chosen, only at night, once per version
publish 2.4 "$sum" key
rm -f "$t/uci.tried"
auto() { rm -f "$t/runner" "$t/run/busy" "$t/run/status.json"; echo "$1" > "$t/uci.auto"; HOUR=$2 zu cron; }
ok 'cron: off does not even check' 'auto 0 3; [ ! -f "$t/run/status.json" ] && [ ! -f "$t/runner" ]'
ok 'cron: notify never installs' 'auto 1 3; has status 2.4 && [ ! -f "$t/runner" ]'
ok 'cron: no install by day' 'auto 2 15; has status 2.4 && [ ! -f "$t/runner" ]'
ok 'cron: installs at night' 'auto 2 3; grep -q "^run sys-update 1100 .*zentra-update install 2.4$" "$t/runner"'
echo 2.4 > "$t/uci.skip"
ok 'cron: not a skipped version' 'auto 2 3; [ ! -f "$t/runner" ]'
rm "$t/uci.skip"
echo 2.4 > "$t/uci.tried"
ok 'cron: not a version flashed before' 'auto 2 3; [ ! -f "$t/runner" ]'
rm "$t/uci.tried"
cp "$t/away" "$t/server/ZentraOS-2.4-HX21-sysupgrade.itb"
ok 'install: remembers what it flashes' 'rm -f "$t/run/busy"; zu install 2.4 && [ "$(cat "$t/uci.tried")" = 2.4 ]'

# never in a bad moment
echo 1 > "$t/uci.auto"; rm -f "$t/uci.tried" "$t/run/busy"
publish 2.4 "$sum" key
mkdir -p "$t/apply/pending"
ok 'install: not while a change waits for its confirmation' 'refused 2.4 pending'
rmdir "$t/apply/pending"
mkdir -p "$t/jobs"; echo 1 > "$t/jobs/sys-ab12.pid"
ok 'install: not while a System job runs' 'refused 2.4 busy'
rm "$t/jobs/sys-ab12.pid"; echo x > "$t/firmware.bin"
ok 'install: not over a file being uploaded' 'rm -f "$t/flashed"; ! zu install 2.4 && has progress "\"error\": *\"busy\"" && [ -f "$t/firmware.bin" ] && [ ! -f "$t/flashed" ]'
touch -d '1 hour ago' "$t/firmware.bin"; rm -f "$t/uci.tried"
ok 'install: an old left-over file does not block' 'zu install 2.4'
rm -f "$t/run/busy" "$t/uci.tried" "$t/flashed"
echo '900.00 1.00' > "$t/uptime"
ok 'cron: not soon after a power cut' 'auto 2 3; [ ! -f "$t/runner" ]'
echo '7200.00 1.00' > "$t/uptime"
DATE=$(date +%F) publish 2.4 "$sum" key
ok 'cron: not a release of today' 'auto 2 3; [ ! -f "$t/runner" ]'
DATE=$(date -d '4 days ago' +%F) publish 2.4 "$sum" key
ok 'cron: a release of four days ago' 'auto 2 3; [ -f "$t/runner" ]'
mkdir -p "$t/rpcd/uci-abc"; echo "network.lan.x='1'" > "$t/rpcd/uci-abc/network"
ok 'cron: not while saved changes are held' 'auto 2 3; [ ! -f "$t/runner" ]'
rm -r "$t/rpcd"

"$UCODE" -S -L "$pkg/root/usr/share/ucode" "$here/test.uc" || fail=1
echo "$pass script checks passed"
exit $fail
