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
echo 'export function cursor() { return { get: () => null }; };' > "$t/stubs/uci.uc"
cp "$here/curl" "$here/helper" "$t/"; chmod +x "$t/curl" "$t/helper"

"$USIGN" -G -s "$t/key.sec" -p "$t/key.pub" -c test
"$USIGN" -G -s "$t/other.sec" -p "$t/other.pub" -c other
echo 'ZentraOS 2.3.1' > "$t/release"
printf 'MemAvailable:     100000 kB\n' > "$t/meminfo"
head -c 1000000 /dev/zero > "$t/server/ZentraOS-2.4-HX21-sysupgrade.itb"
sum=$(sha256sum "$t/server/ZentraOS-2.4-HX21-sysupgrade.itb" | cut -d' ' -f1)

# publish VERSION SHA256 KEY
publish() {
	printf '{"version":"%s","date":"2026-01-01","board":"imou,hx21","file":"ZentraOS-%s-HX21-sysupgrade.itb","size":1000000,"sha256":"%s","notes":{"New":["A thing"]}}' \
		"$1" "$1" "$2" > "$t/server/version.json"
	"$USIGN" -S -m "$t/server/version.json" -s "$t/$3.sec" -x "$t/server/version.json.sig"
}
zu() {
	ZU_DIR="$t/run" ZU_PUB="$t/key.pub" ZU_CURL="$t/curl" ZU_USIGN="$USIGN" ZU_HELPER="$t/helper" ZU_CRON=true \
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
refused() { rm -f "$t/flashed"; ! zu install "$1" && has progress "\"error\": *\"$2\"" && [ ! -f "$t/flashed" ] && [ ! -f "$t/run/busy" ]; }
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

"$UCODE" -S -L "$pkg/root/usr/share/ucode" "$here/test.uc" || fail=1
echo "$pass script checks passed"
exit $fail
