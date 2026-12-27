#!/bin/sh
# Host test for uci-defaults 82_luci-cortex-setup: runs it on fixture
# routers (a root tree plus a fake uci state) and checks whether each one
# is marked as set up, and why.
#   sh defaults.sh SCRIPT FAKE_UCI WORKDIR
set -e
script=$1
fake=$2
work=$3
fail=0
pass=0

mkdir -p "$work/bin"
cp "$fake" "$work/bin/uci"
chmod +x "$work/bin/uci"

# $1 name, $2 shadow root field, $3 uci state JSON,
# $4 extra setup (shell, run in the root), $5 expected
# "done/reason" ("0/" when the wizard should open)
case_() {
	r=$work/$1
	rm -rf "$r"
	mkdir -p "$r/etc/config" "$r/etc/dropbear"
	printf 'root:%s:19000:0:99999:7:::\n' "$2" > "$r/etc/shadow"
	printf '%s\n' "$3" > "$r/uci.json"
	(cd "$r" && eval "$4")

	PATH=$work/bin:$PATH FAKE_UCI_STATE=$r/uci.json CORTEX_SETUP_ROOT=$r sh "$script"

	got=$(python3 -I -c 'import json,sys; s=json.load(open(sys.argv[1])); c=s.get("cortex",{}).get("setup",{}); print("%s/%s/%s/%s" % (c.get(".type"), c.get("done","0"), c.get("reason",""), s.get("_commits",{}).get("cortex",0)))' "$r/uci.json")
	want="setup/$5/1"
	if [ "$got" = "$want" ]; then
		pass=$((pass + 1))
	else
		fail=$((fail + 1))
		echo "FAIL $1: got $got, want $want"
	fi
	[ -f "$r/etc/config/cortex" ] || { fail=$((fail + 1)); echo "FAIL $1: no /etc/config/cortex"; }
}

FRESH='{"system":{"cfg01":{".type":"system","hostname":"OpenWrt"}},"network":{"lan":{".type":"interface","ipaddr":"192.168.1.1"}},"wireless":{"radio0":{".type":"wifi-device"},"default_radio0":{".type":"wifi-iface","device":"radio0","disabled":"1"}}}'

case_ fresh-release '' "$FRESH" ':' '0/'
case_ fresh-other-board '' "$FRESH" ':' '0/'
case_ fresh-254 '' '{"system":{"cfg01":{".type":"system","hostname":"OpenWrt"}},"network":{"lan":{".type":"interface","ipaddr":"192.168.1.254"}}}' ':' '0/'
case_ password '$5$salt$hash' "$FRESH" ':' '1/password'
case_ locked-root '*' "$FRESH" ':' '1/password'
case_ hostname '' '{"system":{"cfg01":{".type":"system","hostname":"home-gw"}}}' ':' '1/customised'
case_ ssh-key '' "$FRESH" 'echo "ssh-ed25519 AAAA k" > etc/dropbear/authorized_keys' '1/customised'
case_ lan-address '' '{"system":{"cfg01":{".type":"system","hostname":"OpenWrt"}},"network":{"lan":{".type":"interface","ipaddr":"10.0.0.1"}}}' ':' '1/customised'
case_ wifi-on '' '{"wireless":{"radio0":{".type":"wifi-device"},"w0":{".type":"wifi-iface","device":"radio0"}}}' ':' '1/customised'
case_ wifi-radio-off '' '{"wireless":{"radio0":{".type":"wifi-device","disabled":"1"},"w0":{".type":"wifi-iface","device":"radio0"}}}' ':' '0/'
case_ already-done '' '{"cortex":{"setup":{".type":"setup","done":"1","how":"completed"}}}' ':' '1/'
case_ done-kept-with-reason '' '{"cortex":{"setup":{".type":"setup","done":"1","reason":"password"}}}' ':' '1/password'
case_ not-done-stays '' '{"cortex":{"setup":{".type":"setup","done":"0"}}}' ':' '0/'

echo "82_luci-cortex-setup: $pass passed, $fail failed"
[ "$fail" = 0 ]
